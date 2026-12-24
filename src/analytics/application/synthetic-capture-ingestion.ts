import { createHash } from 'node:crypto';
import type { SyntheticCaptureApplication } from '../domain/effective-revision.js';

export const SYNTHETIC_CAPTURE_PRODUCER = Symbol('isolated synthetic Capture fixture');
export const SYNTHETIC_EVENT_MAX_BYTES = 4096;
export const SYNTHETIC_REPLAY_LIMIT = 512;

export type IngestionOutcome =
  | 'applied' | 'duplicate' | 'stale' | 'conflict' | 'untrusted-producer'
  | 'invalid-event' | 'oversized-event' | 'rejected' | 'unresolved-gap'
  | 'after-cutoff' | 'capacity' | 'failed';

export type ValidatedCaptureEvent = Readonly<{
  eventId: string;
  fingerprint: string;
  aggregateId: string;
  aggregateVersion: number;
  previousAggregateVersion: number | null;
  application: SyntheticCaptureApplication;
}>;

export interface ReplayResult {
  readonly replaced: boolean;
  readonly outcomes: readonly IngestionOutcome[];
}

export interface SyntheticCaptureInbox {
  process(event: ValidatedCaptureEvent): IngestionOutcome;
  rebuild(events: readonly ValidatedCaptureEvent[]): ReplayResult;
  effective(observationId: string): SyntheticCaptureApplication | undefined;
}

const envelopeFields = [
  'eventId', 'eventType', 'eventVersion', 'occurredAt', 'correlationId',
  'aggregateId', 'aggregateVersion', 'payload',
];
const payloadFields = [
  'observationId', 'revisionId', 'revisionNumber', 'previousRevisionId',
  'previousAggregateVersion', 'estateId', 'divisionId', 'capturedAt', 'suspectedDiseaseId',
];

function fields(value: unknown, keys: readonly string[]): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) ||
      Reflect.ownKeys(value).length !== keys.length) return undefined;
  const result: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) return undefined;
    result[key] = descriptor.value;
  }
  return result;
}
function id(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function instant(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() ===
    (value.includes('.') ? value : value.slice(0, -1) + '.000Z');
}

function parse(producer: unknown, value: unknown): ValidatedCaptureEvent | IngestionOutcome {
  // Trust is passed out of band by the internal fixture adapter.
  if (producer !== SYNTHETIC_CAPTURE_PRODUCER) return 'untrusted-producer';
  const envelope = fields(value, envelopeFields);
  if (!envelope) return 'invalid-event';
  const payload = fields(envelope.payload, payloadFields);
  if (!payload) return 'invalid-event';
  if ([...Object.values(envelope), ...Object.values(payload)].some(
    v => typeof v === 'string' && v.length > SYNTHETIC_EVENT_MAX_BYTES,
  )) return 'oversized-event';

  const { eventId, eventType, eventVersion, occurredAt, correlationId, aggregateId, aggregateVersion } = envelope;
  const { observationId, revisionId, revisionNumber, previousRevisionId, previousAggregateVersion,
    estateId, divisionId, capturedAt, suspectedDiseaseId } = payload;
  const original = eventType === 'capture.observation.submitted.v1';
  if (
    (!original && eventType !== 'capture.revision.applied.v1') ||
    eventVersion !== 1 || !id(eventId) || !id(correlationId) ||
    !id(aggregateId) || aggregateId !== observationId || !positive(aggregateVersion) ||
    !id(revisionId) || !positive(revisionNumber) || !id(estateId) || !id(divisionId) ||
    !instant(occurredAt) || !instant(capturedAt) || Date.parse(occurredAt) < Date.parse(capturedAt) ||
    (suspectedDiseaseId !== null && !id(suspectedDiseaseId)) ||
    (previousRevisionId !== null && !id(previousRevisionId)) ||
    (previousAggregateVersion !== null && !positive(previousAggregateVersion))
  ) return 'invalid-event';
  if (original
    ? revisionNumber !== 1 || previousRevisionId !== null || previousAggregateVersion !== null
    : revisionNumber < 2 || previousRevisionId === null || previousAggregateVersion === null ||
      previousAggregateVersion >= aggregateVersion) return 'invalid-event';

  // The allowlisted scalar fields have fixed ordering, regardless of input key order.
  const canonical = JSON.stringify([
    eventId, eventType, eventVersion, occurredAt, correlationId, aggregateId, aggregateVersion,
    observationId, revisionId, revisionNumber, previousRevisionId, previousAggregateVersion,
    estateId, divisionId, capturedAt, suspectedDiseaseId,
  ]);
  if (Buffer.byteLength(canonical, 'utf8') > SYNTHETIC_EVENT_MAX_BYTES) return 'oversized-event';
  return Object.freeze({
    eventId, aggregateId, aggregateVersion, previousAggregateVersion,
    fingerprint: createHash('sha256').update(canonical).digest('hex'),
    application: Object.freeze({
      provenance: 'synthetic-capture', kind: original ? 'original-finalized' : 'correction-applied',
      evidenceId: eventId, observationId: aggregateId, revisionId, revisionNumber, previousRevisionId,
      estateId, divisionId, capturedAt, appliedAt: occurredAt, suspectedDiseaseId,
    }),
  });
}

export class SyntheticCaptureIngestion {
  constructor(private readonly inbox: SyntheticCaptureInbox) {}

  ingest(producer: unknown, raw: unknown): IngestionOutcome {
    let event: IngestionOutcome | ValidatedCaptureEvent;
    try { event = parse(producer, raw); } catch { return 'invalid-event'; }
    return typeof event === 'string' ? event : this.inbox.process(event);
  }

  replay(producer: unknown, sequence: readonly unknown[]): ReplayResult {
    if (producer !== SYNTHETIC_CAPTURE_PRODUCER) return { replaced: false, outcomes: ['untrusted-producer'] };
    if (sequence.length === 0) return { replaced: false, outcomes: ['invalid-event'] };
    if (sequence.length > SYNTHETIC_REPLAY_LIMIT) return { replaced: false, outcomes: ['capacity'] };
    const valid: ValidatedCaptureEvent[] = [];
    try {
      for (const raw of sequence) {
        const event = parse(producer, raw);
        if (typeof event === 'string') return { replaced: false, outcomes: [event] };
        valid.push(event);
      }
    } catch { return { replaced: false, outcomes: ['invalid-event'] }; }
    return this.inbox.rebuild(valid);
  }

  effective(observationId: string) { return this.inbox.effective(observationId); }
}
