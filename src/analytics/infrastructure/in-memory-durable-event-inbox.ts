import {
  type AggregateVersionState,
  type DurableEventInboxPort,
  type InboxEventRecord,
  type InboxProcessingResult,
  type ValidatedEnvelope,
  type WatermarkRecord,
  type WatermarkStorePort,
  validateEnvelope,
} from '../application/durable-event-inbox.js';

interface InboxState {
  readonly events: Map<string, InboxEventRecord>;
  readonly versions: Map<string, AggregateVersionState>;
  readonly watermarks: Map<string, WatermarkRecord>;
  readonly heldGaps: Map<string, Set<string>>;
}

function eventKey(producerId: string, eventId: string): string {
  return JSON.stringify([producerId, eventId]);
}

function aggregateKey(
  producerId: string,
  aggregateType: string,
  aggregateId: string,
): string {
  return JSON.stringify([producerId, aggregateType, aggregateId]);
}

function watermarkKey(producerId: string, datasetId: string): string {
  return JSON.stringify([producerId, datasetId]);
}

/**
 * In-memory REFERENCE adapter implementing DurableEventInboxPort and WatermarkStorePort.
 *
 * IMPORTANT: This adapter provides single-process copy-on-write atomicity for
 * isolated unit testing ONLY. It does NOT prove PostgreSQL durability, crash
 * recovery, or multi-instance concurrency safety.
 */
export class InMemoryDurableEventInbox
  implements DurableEventInboxPort, WatermarkStorePort
{
  private active: InboxState = {
    events: new Map(),
    versions: new Map(),
    watermarks: new Map(),
    heldGaps: new Map(),
  };
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly beforeCommit?: (event: ValidatedEnvelope) => void,
  ) {}

  private cloneState(): InboxState {
    const heldGaps = new Map<string, Set<string>>();
    for (const [k, v] of this.active.heldGaps.entries()) {
      heldGaps.set(k, new Set(v));
    }
    return {
      events: new Map(this.active.events),
      versions: new Map(this.active.versions),
      watermarks: new Map(this.active.watermarks),
      heldGaps,
    };
  }

  ingest(
    rawEnvelope: unknown,
    datasetId: string,
    applyProjection?: (event: ValidatedEnvelope) => void,
  ): InboxProcessingResult {
    if (typeof datasetId !== 'string' || datasetId.length === 0) {
      return {
        outcome: 'invalid-envelope',
        eventId: null,
        producerId: null,
        aggregateVersion: null,
        reason: 'datasetId must be a non-empty string.',
      };
    }

    const validation = validateEnvelope(rawEnvelope);
    if (!validation.ok) {
      return {
        outcome: 'invalid-envelope',
        eventId: null,
        producerId: null,
        aggregateVersion: null,
        reason: validation.reason,
      };
    }

    const event = validation.envelope;
    const eKey = eventKey(event.producerId, event.eventId);
    const aKey = aggregateKey(
      event.producerId,
      event.aggregateType,
      event.aggregateId,
    );
    const wKey = watermarkKey(event.producerId, datasetId);
    const timestamp = this.now();

    const draft = this.cloneState();
    try {
      const priorEvent = draft.events.get(eKey);
      if (priorEvent) {
        if (priorEvent.fingerprint !== event.fingerprint) {
          return {
            outcome: 'conflict',
            eventId: event.eventId,
            producerId: event.producerId,
            aggregateVersion: event.aggregateVersion,
            reason: 'Event ID already recorded with a different payload fingerprint.',
          };
        }
        if (priorEvent.outcome !== 'version-gap') {
          return {
            outcome: 'duplicate',
            eventId: event.eventId,
            producerId: event.producerId,
            aggregateVersion: event.aggregateVersion,
          };
        }
      }

      const currentVersionState = draft.versions.get(aKey);
      const currentVersion = currentVersionState?.currentVersion;
      const gapSet = draft.heldGaps.get(wKey) ?? new Set<string>();
      const priorWatermark = draft.watermarks.get(wKey);

      const makeRecord = (
        outcome: InboxEventRecord['outcome'],
        processedAt: string | null,
      ): InboxEventRecord =>
        Object.freeze({
          producerId: event.producerId,
          eventId: event.eventId,
          eventType: event.eventType,
          eventVersion: event.eventVersion,
          aggregateType: event.aggregateType,
          aggregateId: event.aggregateId,
          aggregateVersion: event.aggregateVersion,
          previousAggregateVersion: event.previousAggregateVersion,
          occurredAt: event.occurredAt,
          correlationId: event.correlationId,
          fingerprint: event.fingerprint,
          outcome,
          receivedAt: priorEvent?.receivedAt ?? timestamp,
          processedAt,
        });

      // Stale event: strictly older aggregate version than already applied.
      if (
        currentVersion !== undefined &&
        event.aggregateVersion < currentVersion
      ) {
        draft.events.set(eKey, makeRecord('stale', timestamp));
        this.beforeCommit?.(event);
        this.active = draft;
        return {
          outcome: 'stale',
          eventId: event.eventId,
          producerId: event.producerId,
          aggregateVersion: event.aggregateVersion,
        };
      }

      // Same aggregate version with a different eventId (already checked exact duplicate above).
      if (
        currentVersion !== undefined &&
        event.aggregateVersion === currentVersion
      ) {
        return {
          outcome: 'conflict',
          eventId: event.eventId,
          producerId: event.producerId,
          aggregateVersion: event.aggregateVersion,
          reason: 'Aggregate version already applied by another event.',
        };
      }

      // Gap detection: never skip missing predecessors.
      const isInitialEvent =
        currentVersion === undefined && event.previousAggregateVersion === null;
      const isExpectedNext =
        currentVersion !== undefined &&
        event.aggregateVersion > currentVersion &&
        event.previousAggregateVersion === currentVersion;

      if (!isInitialEvent && !isExpectedNext) {
        gapSet.add(eKey);
        draft.heldGaps.set(wKey, gapSet);
        draft.events.set(eKey, makeRecord('version-gap', null));
        draft.watermarks.set(
          wKey,
          Object.freeze({
            producerId: event.producerId,
            datasetId,
            lastEventId: priorWatermark?.lastEventId ?? null,
            lastOccurredAt: priorWatermark?.lastOccurredAt ?? null,
            watermarkCursor: priorWatermark?.watermarkCursor ?? null,
            lastAppliedAt: priorWatermark?.lastAppliedAt ?? null,
            gapCount: gapSet.size,
            checkedAt: timestamp,
          }),
        );
        this.beforeCommit?.(event);
        this.active = draft;
        return {
          outcome: 'version-gap',
          eventId: event.eventId,
          producerId: event.producerId,
          aggregateVersion: event.aggregateVersion,
          reason:
            currentVersion === undefined
              ? 'Missing initial aggregate event.'
              : `Expected previousAggregateVersion ${currentVersion}, received ${String(event.previousAggregateVersion)}.`,
        };
      }

      // Valid next event: apply projection, record inbox, advance version & watermark atomically.
      if (applyProjection) {
        applyProjection(event);
      }

      gapSet.delete(eKey);
      draft.heldGaps.set(wKey, gapSet);
      draft.events.set(eKey, makeRecord('applied', timestamp));
      draft.versions.set(
        aKey,
        Object.freeze({
          producerId: event.producerId,
          aggregateType: event.aggregateType,
          aggregateId: event.aggregateId,
          currentVersion: event.aggregateVersion,
          predecessorVersion: event.previousAggregateVersion,
          updatedAt: timestamp,
        }),
      );
      draft.watermarks.set(
        wKey,
        Object.freeze({
          producerId: event.producerId,
          datasetId,
          lastEventId: event.eventId,
          lastOccurredAt: event.occurredAt,
          watermarkCursor: `${event.aggregateType}:${event.aggregateId}:${event.aggregateVersion}`,
          lastAppliedAt: timestamp,
          gapCount: gapSet.size,
          checkedAt: timestamp,
        }),
      );

      this.beforeCommit?.(event);
      this.active = draft;
      return {
        outcome: 'applied',
        eventId: event.eventId,
        producerId: event.producerId,
        aggregateVersion: event.aggregateVersion,
      };
    } catch (error) {
      // Atomic rollback: draft is discarded; this.active remains completely unchanged.
      return {
        outcome: 'failed',
        eventId: event.eventId,
        producerId: event.producerId,
        aggregateVersion: event.aggregateVersion,
        reason: error instanceof Error ? error.message : 'Transaction failed.',
      };
    }
  }

  /**
   * Serializes concurrent in-process ingestion calls so duplicate deliveries
   * execute atomically one after another without interleaving.
   */
  ingestSerialized(
    rawEnvelope: unknown,
    datasetId: string,
    applyProjection?: (event: ValidatedEnvelope) => void,
  ): Promise<InboxProcessingResult> {
    const run = this.queue.then(() =>
      this.ingest(rawEnvelope, datasetId, applyProjection),
    );
    this.queue = run.catch(() => undefined);
    return run;
  }

  getEvent(producerId: string, eventId: string): InboxEventRecord | undefined {
    return this.active.events.get(eventKey(producerId, eventId));
  }

  getAggregateVersion(
    producerId: string,
    aggregateType: string,
    aggregateId: string,
  ): AggregateVersionState | undefined {
    return this.active.versions.get(
      aggregateKey(producerId, aggregateType, aggregateId),
    );
  }

  getWatermark(
    producerId: string,
    datasetId: string,
  ): WatermarkRecord | undefined {
    return this.active.watermarks.get(watermarkKey(producerId, datasetId));
  }

  listWatermarks(): readonly WatermarkRecord[] {
    return Object.freeze([...this.active.watermarks.values()]);
  }
}
