import { createHash } from 'node:crypto';

/**
 * Producer-agnostic event envelope contract for Analytics ingestion ports.
 * Provisional internal abstraction: does NOT define or assume upstream Cases,
 * Capture, or Identity event DTOs.
 */
export interface EnvelopeRecord<TPayload = unknown> {
  readonly producerId: string;
  readonly eventId: string;
  readonly eventType: string;
  readonly eventVersion: number;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly aggregateVersion: number;
  readonly previousAggregateVersion: number | null;
  readonly occurredAt: string;
  readonly correlationId: string;
  readonly payload: TPayload;
}

export interface ValidatedEnvelope<TPayload = unknown>
  extends EnvelopeRecord<TPayload> {
  readonly fingerprint: string;
  readonly canonicalPayload: string;
}

export type InboxOutcome =
  | 'accepted'
  | 'applied'
  | 'duplicate'
  | 'conflict'
  | 'stale'
  | 'version-gap'
  | 'invalid-envelope'
  | 'failed';

export interface InboxProcessingResult {
  readonly outcome: InboxOutcome;
  readonly eventId: string | null;
  readonly producerId: string | null;
  readonly aggregateVersion: number | null;
  readonly reason?: string;
}

export interface InboxEventRecord {
  readonly producerId: string;
  readonly eventId: string;
  readonly eventType: string;
  readonly eventVersion: number;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly aggregateVersion: number;
  readonly previousAggregateVersion: number | null;
  readonly occurredAt: string;
  readonly correlationId: string;
  readonly fingerprint: string;
  readonly outcome: InboxOutcome;
  readonly receivedAt: string;
  readonly processedAt: string | null;
}

export interface AggregateVersionState {
  readonly producerId: string;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly currentVersion: number;
  readonly predecessorVersion: number | null;
  readonly updatedAt: string;
}

export interface WatermarkRecord {
  readonly producerId: string;
  readonly datasetId: string;
  readonly lastEventId: string | null;
  readonly lastOccurredAt: string | null;
  readonly watermarkCursor: string | null;
  readonly lastAppliedAt: string | null;
  readonly gapCount: number;
  readonly checkedAt: string;
}

export interface WatermarkStorePort {
  getWatermark(producerId: string, datasetId: string): WatermarkRecord | undefined;
  listWatermarks(): readonly WatermarkRecord[];
}

export interface DurableEventInboxPort {
  ingest(
    rawEnvelope: unknown,
    datasetId: string,
    applyProjection?: (event: ValidatedEnvelope) => void,
  ): InboxProcessingResult;
  getEvent(producerId: string, eventId: string): InboxEventRecord | undefined;
  getAggregateVersion(
    producerId: string,
    aggregateType: string,
    aggregateId: string,
  ): AggregateVersionState | undefined;
}

const REQUIRED_ENVELOPE_KEYS = [
  'producerId',
  'eventId',
  'eventType',
  'eventVersion',
  'aggregateType',
  'aggregateId',
  'aggregateVersion',
  'previousAggregateVersion',
  'occurredAt',
  'correlationId',
  'payload',
] as const;

export const ENVELOPE_MAX_BYTES = 16384;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isStrictUtcIsoInstant(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)
  ) {
    return false;
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return false;
  const normalized = value.includes('.') ? value : `${value.slice(0, -1)}.000Z`;
  return new Date(ms).toISOString() === normalized;
}

/**
 * Deterministic canonical JSON serializer:
 * - Sorts plain-object keys lexicographically (UTF-16 code units).
 * - Preserves exact opaque string values (no trimming or case conversion).
 * - Rejects circular references, undefined, functions, symbols, and non-finite numbers.
 */
export function canonicalizeJson(value: unknown, seen = new WeakSet<object>()): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('Non-finite number is not allowed in canonical JSON.');
    }
    return JSON.stringify(value);
  }
  if (typeof value !== 'object') {
    throw new TypeError(`Unsupported value type in canonical JSON: ${typeof value}`);
  }
  if (seen.has(value)) {
    throw new TypeError('Circular reference is not allowed in canonical JSON.');
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value.map((item) => canonicalizeJson(item, seen)).join(',')}]`;
    }
    if (!isPlainRecord(value)) {
      throw new TypeError('Only plain JSON objects are allowed in canonical JSON.');
    }
    const keys = Object.keys(value).sort();
    const parts = keys.map((key) => {
      const entry = value[key];
      if (entry === undefined) {
        throw new TypeError(`Undefined value for key "${key}" is not allowed in canonical JSON.`);
      }
      return `${JSON.stringify(key)}:${canonicalizeJson(entry, seen)}`;
    });
    return `{${parts.join(',')}}`;
  } finally {
    seen.delete(value);
  }
}

export function computeEnvelopeFingerprint(
  envelope: EnvelopeRecord,
  canonicalPayload?: string,
): string {
  const payloadText = canonicalPayload ?? canonicalizeJson(envelope.payload);
  const canonicalEnvelope = JSON.stringify([
    envelope.producerId,
    envelope.eventId,
    envelope.eventType,
    envelope.eventVersion,
    envelope.aggregateType,
    envelope.aggregateId,
    envelope.aggregateVersion,
    envelope.previousAggregateVersion,
    envelope.occurredAt,
    envelope.correlationId,
    payloadText,
  ]);
  return createHash('sha256').update(canonicalEnvelope, 'utf8').digest('hex');
}

export type EnvelopeValidationResult =
  | { readonly ok: true; readonly envelope: ValidatedEnvelope }
  | { readonly ok: false; readonly reason: string };

export function validateEnvelope(raw: unknown): EnvelopeValidationResult {
  if (!isPlainRecord(raw)) {
    return { ok: false, reason: 'Envelope must be a plain object.' };
  }
  const ownKeys = Reflect.ownKeys(raw);
  if (ownKeys.length !== REQUIRED_ENVELOPE_KEYS.length) {
    return { ok: false, reason: 'Envelope keys do not match required schema.' };
  }
  for (const key of REQUIRED_ENVELOPE_KEYS) {
    const desc = Object.getOwnPropertyDescriptor(raw, key);
    if (!desc || !('value' in desc)) {
      return { ok: false, reason: `Missing envelope field: ${key}` };
    }
  }

  const producerId = raw.producerId;
  const eventId = raw.eventId;
  const eventType = raw.eventType;
  const eventVersion = raw.eventVersion;
  const aggregateType = raw.aggregateType;
  const aggregateId = raw.aggregateId;
  const aggregateVersion = raw.aggregateVersion;
  const previousAggregateVersion = raw.previousAggregateVersion;
  const occurredAt = raw.occurredAt;
  const correlationId = raw.correlationId;
  const payload = raw.payload;

  if (
    !isNonEmptyString(producerId) ||
    !isNonEmptyString(eventId) ||
    !isNonEmptyString(eventType) ||
    !isPositiveSafeInt(eventVersion) ||
    !isNonEmptyString(aggregateType) ||
    !isNonEmptyString(aggregateId) ||
    !isPositiveSafeInt(aggregateVersion) ||
    !isStrictUtcIsoInstant(occurredAt) ||
    !isNonEmptyString(correlationId)
  ) {
    return { ok: false, reason: 'One or more envelope fields are invalid.' };
  }

  if (
    previousAggregateVersion !== null &&
    (!isPositiveSafeInt(previousAggregateVersion) ||
      previousAggregateVersion >= aggregateVersion)
  ) {
    return {
      ok: false,
      reason: 'previousAggregateVersion must be null or a positive integer less than aggregateVersion.',
    };
  }

  let canonicalPayload: string;
  try {
    canonicalPayload = canonicalizeJson(payload);
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : 'Invalid payload.',
    };
  }

  const envelope: EnvelopeRecord = Object.freeze({
    producerId,
    eventId,
    eventType,
    eventVersion,
    aggregateType,
    aggregateId,
    aggregateVersion,
    previousAggregateVersion,
    occurredAt,
    correlationId,
    payload,
  });

  if (
    Buffer.byteLength(
      JSON.stringify([
        producerId,
        eventId,
        eventType,
        eventVersion,
        aggregateType,
        aggregateId,
        aggregateVersion,
        previousAggregateVersion,
        occurredAt,
        correlationId,
        canonicalPayload,
      ]),
      'utf8',
    ) > ENVELOPE_MAX_BYTES
  ) {
    return { ok: false, reason: 'Envelope exceeds maximum allowed size.' };
  }

  const fingerprint = computeEnvelopeFingerprint(envelope, canonicalPayload);
  return {
    ok: true,
    envelope: Object.freeze({
      ...envelope,
      fingerprint,
      canonicalPayload,
    }),
  };
}

/**
 * Master Standard v0.9 shared 8-field top-level wire envelope.
 * Kept strictly separate from internal ingestion metadata (`IngestionMetadata`).
 */
export interface SharedWireEnvelope<TPayload = unknown> {
  readonly eventId: string;
  readonly eventType: string;
  readonly eventVersion: number;
  readonly occurredAt: string;
  readonly correlationId: string;
  readonly aggregateId: string;
  readonly aggregateVersion: number;
  readonly payload: TPayload;
}

export interface IngestionMetadata {
  readonly producerId: string;
  readonly aggregateType: string;
  readonly previousAggregateVersion: number | null;
}

const SHARED_WIRE_ENVELOPE_KEYS = [
  'eventId',
  'eventType',
  'eventVersion',
  'occurredAt',
  'correlationId',
  'aggregateId',
  'aggregateVersion',
  'payload',
] as const;

export function adaptSharedWireEnvelope(
  rawWireEnvelope: unknown,
  metadata: IngestionMetadata,
): EnvelopeValidationResult {
  if (!isPlainRecord(rawWireEnvelope)) {
    return { ok: false, reason: 'Wire envelope must be a plain object.' };
  }
  const ownKeys = Reflect.ownKeys(rawWireEnvelope);
  if (ownKeys.length !== SHARED_WIRE_ENVELOPE_KEYS.length) {
    return {
      ok: false,
      reason: 'Wire envelope keys do not match the 8-field shared schema.',
    };
  }
  for (const key of SHARED_WIRE_ENVELOPE_KEYS) {
    const desc = Object.getOwnPropertyDescriptor(rawWireEnvelope, key);
    if (!desc || !('value' in desc)) {
      return { ok: false, reason: `Missing wire envelope field: ${key}` };
    }
  }
  if (!isPlainRecord(metadata)) {
    return { ok: false, reason: 'Ingestion metadata must be a plain object.' };
  }
  return validateEnvelope({
    producerId: metadata.producerId,
    eventId: rawWireEnvelope.eventId,
    eventType: rawWireEnvelope.eventType,
    eventVersion: rawWireEnvelope.eventVersion,
    aggregateType: metadata.aggregateType,
    aggregateId: rawWireEnvelope.aggregateId,
    aggregateVersion: rawWireEnvelope.aggregateVersion,
    previousAggregateVersion: metadata.previousAggregateVersion,
    occurredAt: rawWireEnvelope.occurredAt,
    correlationId: rawWireEnvelope.correlationId,
    payload: rawWireEnvelope.payload,
  });
}
