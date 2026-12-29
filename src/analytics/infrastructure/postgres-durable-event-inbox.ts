import {
  adaptSharedWireEnvelope,
  validateEnvelope,
  type InboxProcessingResult,
  type IngestionMetadata,
  type ValidatedEnvelope,
} from '../application/durable-event-inbox.js';

export interface PgQueryResult<TRow = Record<string, unknown>> {
  readonly rows: readonly TRow[];
}

export interface PgTransactionClient {
  query<TRow = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<PgQueryResult<TRow>>;
}

export interface PgTransactionRunner {
  inTransaction<T>(fn: (tx: PgTransactionClient) => Promise<T>): Promise<T>;
}

interface ExistingInboxRow {
  payload_sha256: string;
  outcome: string;
}

interface ExistingVersionRow {
  current_version: string | number;
}

const SELECT_EXISTING_EVENT_SQL = `
  SELECT payload_sha256, outcome
  FROM analytics_ingestion.event_inbox
  WHERE producer_id = $1 AND event_id = $2
  FOR UPDATE
`;

const SELECT_VERSION_FOR_UPDATE_SQL = `
  SELECT current_version
  FROM analytics_ingestion.aggregate_versions
  WHERE producer_id = $1 AND aggregate_type = $2 AND aggregate_id = $3
  FOR UPDATE
`;

const UPSERT_EVENT_INBOX_SQL = `
  INSERT INTO analytics_ingestion.event_inbox (
    producer_id, event_id, event_type, event_version,
    aggregate_type, aggregate_id, aggregate_version, previous_aggregate_version,
    occurred_at, received_at, processed_at, correlation_id, payload_sha256, outcome
  ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
  ON CONFLICT (producer_id, event_id)
  DO UPDATE SET
    outcome = EXCLUDED.outcome,
    processed_at = EXCLUDED.processed_at
  WHERE analytics_ingestion.event_inbox.outcome = 'version-gap'
`;

// Stale distinct eventIds may reuse an aggregate_version already recorded in event_inbox.
// Use ON CONFLICT DO NOTHING so event_inbox_aggregate_version_uq does not fail the
// stale check with SQLSTATE 23505; existing rows and watermarks remain untouched.
const INSERT_STALE_EVENT_INBOX_SQL = `
  INSERT INTO analytics_ingestion.event_inbox (
    producer_id, event_id, event_type, event_version,
    aggregate_type, aggregate_id, aggregate_version, previous_aggregate_version,
    occurred_at, received_at, processed_at, correlation_id, payload_sha256, outcome
  ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
  ON CONFLICT DO NOTHING
`;

const UPSERT_AGGREGATE_VERSION_SQL = `
  INSERT INTO analytics_ingestion.aggregate_versions (
    producer_id, aggregate_type, aggregate_id, current_version, predecessor_version, updated_at
  ) VALUES ($1,$2,$3,$4,$5,$6)
  ON CONFLICT (producer_id, aggregate_type, aggregate_id)
  DO UPDATE SET
    current_version = EXCLUDED.current_version,
    predecessor_version = EXCLUDED.predecessor_version,
    updated_at = EXCLUDED.updated_at
`;

const ADVANCE_WATERMARK_SQL = `
  INSERT INTO analytics_ingestion.source_watermarks (
    producer_id, dataset_id, last_event_id, last_occurred_at,
    watermark_cursor, last_applied_at, gap_count, checked_at
  ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
  ON CONFLICT (producer_id, dataset_id)
  DO UPDATE SET
    last_event_id = EXCLUDED.last_event_id,
    last_occurred_at = EXCLUDED.last_occurred_at,
    watermark_cursor = EXCLUDED.watermark_cursor,
    last_applied_at = EXCLUDED.last_applied_at,
    gap_count = GREATEST(0, analytics_ingestion.source_watermarks.gap_count - $9),
    checked_at = EXCLUDED.checked_at
`;

const RECORD_GAP_WATERMARK_SQL = `
  INSERT INTO analytics_ingestion.source_watermarks (
    producer_id, dataset_id, last_event_id, last_occurred_at,
    watermark_cursor, last_applied_at, gap_count, checked_at
  ) VALUES ($1,$2,NULL,NULL,NULL,NULL,1,$3)
  ON CONFLICT (producer_id, dataset_id)
  DO UPDATE SET
    gap_count = analytics_ingestion.source_watermarks.gap_count + 1,
    checked_at = EXCLUDED.checked_at
`;

/**
 * Transactional PostgreSQL implementation of durable Analytics event ingestion.
 * Unifies `event_inbox`, `aggregate_versions`, `applyProjection`, and `source_watermarks`
 * inside a single database transaction.
 */
export class PostgresDurableEventInbox {
  constructor(
    private readonly runner: PgTransactionRunner,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  async ingestWireEnvelope(
    rawWireEnvelope: unknown,
    metadata: IngestionMetadata,
    datasetId: string,
    applyProjection?: (event: ValidatedEnvelope, tx: PgTransactionClient) => Promise<void> | void,
  ): Promise<InboxProcessingResult> {
    const adapted = adaptSharedWireEnvelope(rawWireEnvelope, metadata);
    if (!adapted.ok) {
      return {
        outcome: 'invalid-envelope',
        eventId: null,
        producerId: null,
        aggregateVersion: null,
        reason: adapted.reason,
      };
    }
    return this.persistValidated(adapted.envelope, datasetId, applyProjection);
  }

  async ingest(
    rawEnvelope: unknown,
    datasetId: string,
    applyProjection?: (event: ValidatedEnvelope, tx: PgTransactionClient) => Promise<void> | void,
  ): Promise<InboxProcessingResult> {
    const validated = validateEnvelope(rawEnvelope);
    if (!validated.ok) {
      return {
        outcome: 'invalid-envelope',
        eventId: null,
        producerId: null,
        aggregateVersion: null,
        reason: validated.reason,
      };
    }
    return this.persistValidated(validated.envelope, datasetId, applyProjection);
  }

  private async persistValidated(
    envelope: ValidatedEnvelope,
    datasetId: string,
    applyProjection?: (event: ValidatedEnvelope, tx: PgTransactionClient) => Promise<void> | void,
  ): Promise<InboxProcessingResult> {
    if (!datasetId || datasetId.trim().length === 0) {
      return {
        outcome: 'invalid-envelope',
        eventId: envelope.eventId,
        producerId: envelope.producerId,
        aggregateVersion: envelope.aggregateVersion,
        reason: 'datasetId must be a non-empty string.',
      };
    }

    const timestamp = this.now();
    try {
      return await this.runner.inTransaction(async (tx) => {
        const existing = await tx.query<ExistingInboxRow>(SELECT_EXISTING_EVENT_SQL, [
          envelope.producerId,
          envelope.eventId,
        ]);
        const prior = existing.rows[0];
        let resolvingGap = false;
        if (prior) {
          if (prior.payload_sha256 !== envelope.fingerprint) {
            return {
              outcome: 'conflict',
              eventId: envelope.eventId,
              producerId: envelope.producerId,
              aggregateVersion: envelope.aggregateVersion,
              reason: 'Event ID already exists with a different payload fingerprint.',
            };
          }
          if (prior.outcome !== 'version-gap') {
            return {
              outcome: 'duplicate',
              eventId: envelope.eventId,
              producerId: envelope.producerId,
              aggregateVersion: envelope.aggregateVersion,
            };
          }
          resolvingGap = true;
        }

        const versionRes = await tx.query<ExistingVersionRow>(
          SELECT_VERSION_FOR_UPDATE_SQL,
          [envelope.producerId, envelope.aggregateType, envelope.aggregateId],
        );
        const currentVersion = versionRes.rows[0]
          ? Number(versionRes.rows[0].current_version)
          : 0;

        if (envelope.aggregateVersion <= currentVersion) {
          await tx.query(INSERT_STALE_EVENT_INBOX_SQL, [
            envelope.producerId,
            envelope.eventId,
            envelope.eventType,
            envelope.eventVersion,
            envelope.aggregateType,
            envelope.aggregateId,
            envelope.aggregateVersion,
            envelope.previousAggregateVersion,
            envelope.occurredAt,
            timestamp,
            timestamp,
            envelope.correlationId,
            envelope.fingerprint,
            'stale',
          ]);
          return {
            outcome: 'stale',
            eventId: envelope.eventId,
            producerId: envelope.producerId,
            aggregateVersion: envelope.aggregateVersion,
          };
        }

        const isGap =
          (currentVersion === 0 && envelope.previousAggregateVersion !== null) ||
          (currentVersion > 0 &&
            envelope.previousAggregateVersion !== currentVersion &&
            envelope.aggregateVersion !== currentVersion + 1);

        if (isGap) {
          if (!resolvingGap) {
            await tx.query(UPSERT_EVENT_INBOX_SQL, [
              envelope.producerId,
              envelope.eventId,
              envelope.eventType,
              envelope.eventVersion,
              envelope.aggregateType,
              envelope.aggregateId,
              envelope.aggregateVersion,
              envelope.previousAggregateVersion,
              envelope.occurredAt,
              timestamp,
              null,
              envelope.correlationId,
              envelope.fingerprint,
              'version-gap',
            ]);
            await tx.query(RECORD_GAP_WATERMARK_SQL, [
              envelope.producerId,
              datasetId,
              timestamp,
            ]);
          }
          return {
            outcome: 'version-gap',
            eventId: envelope.eventId,
            producerId: envelope.producerId,
            aggregateVersion: envelope.aggregateVersion,
            reason: 'Missing predecessor aggregate version.',
          };
        }

        if (applyProjection) {
          await applyProjection(envelope, tx);
        }

        await tx.query(UPSERT_EVENT_INBOX_SQL, [
          envelope.producerId,
          envelope.eventId,
          envelope.eventType,
          envelope.eventVersion,
          envelope.aggregateType,
          envelope.aggregateId,
          envelope.aggregateVersion,
          envelope.previousAggregateVersion,
          envelope.occurredAt,
          timestamp,
          timestamp,
          envelope.correlationId,
          envelope.fingerprint,
          'applied',
        ]);

        await tx.query(UPSERT_AGGREGATE_VERSION_SQL, [
          envelope.producerId,
          envelope.aggregateType,
          envelope.aggregateId,
          envelope.aggregateVersion,
          envelope.previousAggregateVersion,
          timestamp,
        ]);

        const cursor = `${envelope.aggregateType}:${envelope.aggregateId}:${envelope.aggregateVersion}`;
        await tx.query(ADVANCE_WATERMARK_SQL, [
          envelope.producerId,
          datasetId,
          envelope.eventId,
          envelope.occurredAt,
          cursor,
          timestamp,
          0,
          timestamp,
          resolvingGap ? 1 : 0,
        ]);

        return {
          outcome: 'applied',
          eventId: envelope.eventId,
          producerId: envelope.producerId,
          aggregateVersion: envelope.aggregateVersion,
        };
      });
    } catch (error) {
      return {
        outcome: 'failed',
        eventId: envelope.eventId,
        producerId: envelope.producerId,
        aggregateVersion: envelope.aggregateVersion,
        reason: error instanceof Error ? error.message : 'Transaction failed.',
      };
    }
  }
}
