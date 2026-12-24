import { describe, expect, it } from 'vitest';
import {
  adaptSharedWireEnvelope,
  canonicalizeJson,
  computeEnvelopeFingerprint,
  validateEnvelope,
  type EnvelopeRecord,
  type SharedWireEnvelope,
} from './durable-event-inbox.js';
import { InMemoryDurableEventInbox } from '../infrastructure/in-memory-durable-event-inbox.js';

function makeEnvelope(overrides: Partial<EnvelopeRecord> = {}): EnvelopeRecord {
  return {
    producerId: 'producer-alpha',
    eventId: 'evt-001',
    eventType: 'sample.entity.created',
    eventVersion: 1,
    aggregateType: 'sample_entity',
    aggregateId: 'agg-100',
    aggregateVersion: 1,
    previousAggregateVersion: null,
    occurredAt: '2026-10-20T08:00:00Z',
    correlationId: 'corr-001',
    payload: { alpha: 1, beta: 'two', nested: { z: true, a: null } },
    ...overrides,
  };
}

describe('Generic Durable Event Inbox & Watermark Reference Adapter', () => {
  it('accepts and applies a new valid event and advances version and watermark', () => {
    const inbox = new InMemoryDurableEventInbox(() => '2026-10-20T08:00:05.000Z');
    const applied: string[] = [];

    const result = inbox.ingest(makeEnvelope(), 'dataset-a', (ev) => {
      applied.push(`${ev.aggregateId}@${ev.aggregateVersion}`);
    });

    expect(result).toMatchObject({
      outcome: 'applied',
      eventId: 'evt-001',
      producerId: 'producer-alpha',
      aggregateVersion: 1,
    });
    expect(applied).toEqual(['agg-100@1']);
    expect(inbox.getAggregateVersion('producer-alpha', 'sample_entity', 'agg-100')).toMatchObject({
      currentVersion: 1,
      predecessorVersion: null,
    });
    expect(inbox.getWatermark('producer-alpha', 'dataset-a')).toEqual({
      producerId: 'producer-alpha',
      datasetId: 'dataset-a',
      lastEventId: 'evt-001',
      lastOccurredAt: '2026-10-20T08:00:00Z',
      watermarkCursor: 'sample_entity:agg-100:1',
      lastAppliedAt: '2026-10-20T08:00:05.000Z',
      gapCount: 0,
      checkedAt: '2026-10-20T08:00:05.000Z',
    });
  });

  it('deduplicates exact duplicates regardless of payload key order', () => {
    const inbox = new InMemoryDurableEventInbox();
    let applyCount = 0;
    const ev1 = makeEnvelope({ payload: { b: 2, a: 1, nested: { y: 2, x: 1 } } });
    const ev2 = makeEnvelope({ payload: { nested: { x: 1, y: 2 }, a: 1, b: 2 } });

    expect(canonicalizeJson(ev1.payload)).toBe(canonicalizeJson(ev2.payload));
    expect(computeEnvelopeFingerprint(ev1)).toBe(computeEnvelopeFingerprint(ev2));

    expect(inbox.ingest(ev1, 'dataset-a', () => { applyCount++; }).outcome).toBe('applied');
    expect(inbox.ingest(ev2, 'dataset-a', () => { applyCount++; }).outcome).toBe('duplicate');
    expect(applyCount).toBe(1);
  });

  it('reports conflict and preserves original event when eventId is reused with different payload', () => {
    const inbox = new InMemoryDurableEventInbox();
    const ev1 = makeEnvelope({ payload: { status: 'initial' } });
    const ev2 = makeEnvelope({ payload: { status: 'tampered' } });

    expect(inbox.ingest(ev1, 'dataset-a').outcome).toBe('applied');
    const original = inbox.getEvent('producer-alpha', 'evt-001');
    const conflict = inbox.ingest(ev2, 'dataset-a');

    expect(conflict.outcome).toBe('conflict');
    expect(inbox.getEvent('producer-alpha', 'evt-001')).toEqual(original);
  });

  it.each([
    ['null envelope', null],
    ['empty eventId', makeEnvelope({ eventId: '' })],
    ['empty aggregateId', makeEnvelope({ aggregateId: '' })],
    ['empty eventType', makeEnvelope({ eventType: '' })],
    ['zero eventVersion', makeEnvelope({ eventVersion: 0 })],
    ['invalid occurredAt', makeEnvelope({ occurredAt: '2026-02-31T08:00:00Z' })],
    ['non-UTC occurredAt', makeEnvelope({ occurredAt: '2026-10-20T13:30:00+05:30' })],
    ['previousAggregateVersion >= aggregateVersion', makeEnvelope({ aggregateVersion: 2, previousAggregateVersion: 2 })],
    ['extra unknown key', { ...makeEnvelope(), extra: 'nope' }],
    ['non-finite payload number', makeEnvelope({ payload: { value: Number.NaN } })],
  ])('safely rejects invalid envelope: %s', (_label, bad) => {
    const inbox = new InMemoryDurableEventInbox();
    expect(validateEnvelope(bad).ok).toBe(false);
    expect(inbox.ingest(bad, 'dataset-a').outcome).toBe('invalid-envelope');
    expect(inbox.listWatermarks()).toEqual([]);
  });

  it('marks older aggregate version deliveries as stale without regressing version or watermark', () => {
    const inbox = new InMemoryDurableEventInbox();
    const v1 = makeEnvelope({ eventId: 'evt-1', aggregateVersion: 1, previousAggregateVersion: null });
    const v2 = makeEnvelope({ eventId: 'evt-2', aggregateVersion: 2, previousAggregateVersion: 1, occurredAt: '2026-10-20T09:00:00Z' });
    const staleNewId = makeEnvelope({ eventId: 'evt-old', aggregateVersion: 1, previousAggregateVersion: null });

    expect(inbox.ingest(v1, 'dataset-a').outcome).toBe('applied');
    expect(inbox.ingest(v2, 'dataset-a').outcome).toBe('applied');
    expect(inbox.ingest(staleNewId, 'dataset-a').outcome).toBe('stale');

    expect(inbox.getAggregateVersion('producer-alpha', 'sample_entity', 'agg-100')?.currentVersion).toBe(2);
    expect(inbox.getWatermark('producer-alpha', 'dataset-a')?.lastEventId).toBe('evt-2');
  });

  it('holds version gaps without advancing watermark, then applies cleanly once predecessor arrives', () => {
    const inbox = new InMemoryDurableEventInbox();
    const v1 = makeEnvelope({ eventId: 'evt-1', aggregateVersion: 1, previousAggregateVersion: null, occurredAt: '2026-10-20T08:00:00Z' });
    const v2 = makeEnvelope({ eventId: 'evt-2', aggregateVersion: 2, previousAggregateVersion: 1, occurredAt: '2026-10-20T09:00:00Z' });
    const v3 = makeEnvelope({ eventId: 'evt-3', aggregateVersion: 3, previousAggregateVersion: 2, occurredAt: '2026-10-20T10:00:00Z' });

    // Apply v1, then receive v3 before v2 -> gap held, watermark stays at v1.
    expect(inbox.ingest(v1, 'dataset-a').outcome).toBe('applied');
    expect(inbox.ingest(v3, 'dataset-a').outcome).toBe('version-gap');
    expect(inbox.getWatermark('producer-alpha', 'dataset-a')).toMatchObject({
      lastEventId: 'evt-1',
      watermarkCursor: 'sample_entity:agg-100:1',
      gapCount: 1,
    });
    expect(inbox.getEvent('producer-alpha', 'evt-3')?.outcome).toBe('version-gap');

    // Predecessor v2 arrives -> watermark advances to v2, gap still 1 until v3 retries.
    expect(inbox.ingest(v2, 'dataset-a').outcome).toBe('applied');
    expect(inbox.getWatermark('producer-alpha', 'dataset-a')).toMatchObject({
      lastEventId: 'evt-2',
      gapCount: 1,
    });

    // Retry v3 -> applied cleanly, gapCount drops to 0.
    expect(inbox.ingest(v3, 'dataset-a').outcome).toBe('applied');
    expect(inbox.getAggregateVersion('producer-alpha', 'sample_entity', 'agg-100')?.currentVersion).toBe(3);
    expect(inbox.getWatermark('producer-alpha', 'dataset-a')).toMatchObject({
      lastEventId: 'evt-3',
      watermarkCursor: 'sample_entity:agg-100:3',
      gapCount: 0,
    });
  });

  it('keeps watermark and event state isolated across producers', () => {
    const inbox = new InMemoryDurableEventInbox();
    expect(inbox.ingest(makeEnvelope({ producerId: 'prod-a', eventId: 'shared-id' }), 'ds-1').outcome).toBe('applied');
    expect(inbox.ingest(makeEnvelope({ producerId: 'prod-b', eventId: 'shared-id' }), 'ds-1').outcome).toBe('applied');
    expect(inbox.listWatermarks()).toHaveLength(2);
  });

  it('rolls back inbox, aggregate version, and watermark atomically on failure and permits clean retry', () => {
    let fail = true;
    const inbox = new InMemoryDurableEventInbox(
      () => '2026-10-20T08:00:05.000Z',
      () => {
        if (fail) throw new Error('Simulated pre-commit failure');
      },
    );
    const ev = makeEnvelope();
    const failed = inbox.ingest(ev, 'dataset-a');

    expect(failed.outcome).toBe('failed');
    expect(inbox.getEvent('producer-alpha', 'evt-001')).toBeUndefined();
    expect(inbox.getAggregateVersion('producer-alpha', 'sample_entity', 'agg-100')).toBeUndefined();
    expect(inbox.getWatermark('producer-alpha', 'dataset-a')).toBeUndefined();

    fail = false;
    expect(inbox.ingest(ev, 'dataset-a').outcome).toBe('applied');
    expect(inbox.getEvent('producer-alpha', 'evt-001')?.outcome).toBe('applied');
    expect(inbox.getAggregateVersion('producer-alpha', 'sample_entity', 'agg-100')?.currentVersion).toBe(1);
    expect(inbox.getWatermark('producer-alpha', 'dataset-a')?.lastEventId).toBe('evt-001');
  });

  it('serializes concurrent duplicate deliveries so exactly one applies and the rest duplicate', async () => {
    const inbox = new InMemoryDurableEventInbox();
    let applyCount = 0;
    const ev = makeEnvelope();

    const outcomes = await Promise.all([
      inbox.ingestSerialized(ev, 'dataset-a', () => { applyCount++; }),
      inbox.ingestSerialized(ev, 'dataset-a', () => { applyCount++; }),
      inbox.ingestSerialized(ev, 'dataset-a', () => { applyCount++; }),
    ]);

    expect(outcomes.filter((r) => r.outcome === 'applied')).toHaveLength(1);
    expect(outcomes.filter((r) => r.outcome === 'duplicate')).toHaveLength(2);
    expect(applyCount).toBe(1);
  });

  it('adapts a strict 8-field Master Standard wire envelope with exact fingerprint parity', () => {
    const wire: SharedWireEnvelope = {
      eventId: 'evt-001',
      eventType: 'sample.entity.created',
      eventVersion: 1,
      occurredAt: '2026-10-20T08:00:00Z',
      correlationId: 'corr-001',
      aggregateId: 'agg-100',
      aggregateVersion: 1,
      payload: { nested: { a: null, z: true }, beta: 'two', alpha: 1 },
    };
    const meta = {
      producerId: 'producer-alpha',
      aggregateType: 'sample_entity',
      previousAggregateVersion: null,
    };

    const adapted = adaptSharedWireEnvelope(wire, meta);
    const direct = validateEnvelope(makeEnvelope());
    expect(adapted.ok).toBe(true);
    expect(direct.ok).toBe(true);
    if (adapted.ok && direct.ok) {
      expect(adapted.envelope.fingerprint).toBe(direct.envelope.fingerprint);
      expect(adapted.envelope.producerId).toBe('producer-alpha');
    }

    expect(adaptSharedWireEnvelope({ ...wire, extra: true }, meta).ok).toBe(false);
    const { payload: _omitted, ...missing } = wire;
    expect(adaptSharedWireEnvelope(missing, meta).ok).toBe(false);
    expect(adaptSharedWireEnvelope(wire, { ...meta, producerId: '' }).ok).toBe(false);
  });
});
