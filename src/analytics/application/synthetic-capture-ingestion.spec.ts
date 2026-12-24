import { InMemoryCaptureInbox } from '../infrastructure/in-memory-capture-inbox.js';
import { SYNTHETIC_CAPTURE_PRODUCER as capture, SyntheticCaptureIngestion } from './synthetic-capture-ingestion.js';

const cutoff = Date.parse('2026-10-24T15:00:00Z');
const original = {
  eventId: ' original evidence ', eventType: 'capture.observation.submitted.v1',
  eventVersion: 1, occurredAt: '2026-10-02T07:30:00Z', correlationId: ' correlation ',
  aggregateId: ' OBS / opaque ', aggregateVersion: 10,
  payload: {
    observationId: ' OBS / opaque ', revisionId: ' REV / one ', revisionNumber: 1,
    previousRevisionId: null as string | null, previousAggregateVersion: null as number | null,
    estateId: ' E / one ', divisionId: ' D / one ', capturedAt: '2026-10-02T06:30:00Z',
    suspectedDiseaseId: 'disease-02',
  },
};
const correction = {
  ...original, eventId: ' correction evidence ', eventType: 'capture.revision.applied.v1',
  occurredAt: '2026-10-12T07:30:00Z', aggregateVersion: 27,
  payload: {
    ...original.payload, revisionId: ' REV / two ', revisionNumber: 2,
    previousRevisionId: original.payload.revisionId, previousAggregateVersion: 10,
    suspectedDiseaseId: 'disease-01',
  },
};
const third = {
  ...correction, eventId: 'third evidence', occurredAt: '2026-10-13T07:30:00Z', aggregateVersion: 56,
  payload: { ...correction.payload, revisionId: 'revision three', revisionNumber: 3,
    previousRevisionId: correction.payload.revisionId, previousAggregateVersion: 27 },
};
const id = original.aggregateId;
const make = (capacity?: number, beforePublish?: () => void) =>
  new SyntheticCaptureIngestion(new InMemoryCaptureInbox(cutoff, capacity, beforePublish));

describe('Isolated Capture envelope and inbox', () => {
  it('accepts trusted Capture evidence and preserves opaque identities', () => {
    const service = make();
    expect(service.ingest(capture, original)).toBe('applied');
    expect(service.effective(id)).toMatchObject({
      observationId: id, revisionId: original.payload.revisionId,
      estateId: original.payload.estateId, divisionId: original.payload.divisionId,
    });
    expect(service.effective(id.trim())).toBeUndefined();
  });

  it.each([
    ['unsupported type', { ...original, eventType: 'capture.correction.pending.v1' }, 'invalid-event'],
    ['Review approval', { ...original, eventType: 'review.approval.v1' }, 'invalid-event'],
    ['Cases diagnosis', { ...original, eventType: 'cases.diagnosis.v1' }, 'invalid-event'],
    ['schema version', { ...original, eventVersion: 2 }, 'invalid-event'],
    ['missing field', { ...original, correlationId: undefined }, 'invalid-event'],
    ['bad timestamp', { ...original, occurredAt: '2026-02-31T07:30:00Z' }, 'invalid-event'],
    ['empty ID', { ...original, eventId: '' }, 'invalid-event'],
    ['aggregate mismatch', { ...original, aggregateId: 'wrong observation' }, 'invalid-event'],
    ['incomplete payload', { ...original, payload: { ...original.payload, revisionId: undefined } }, 'invalid-event'],
    ['caller producer field', { ...original, producer: 'Capture' }, 'invalid-event'],
    ['oversized value', { ...original, correlationId: 'λ'.repeat(4096) }, 'oversized-event'],
  ] as const)('rejects %s before mutation', (_, event, expected) => {
    const service = make();
    expect(service.ingest(capture, event)).toBe(expected);
    expect(service.effective(id)).toBeUndefined();
  });

  it('never accepts caller-supplied producer identity, even after a trusted delivery', () => {
    const service = make();
    expect(service.ingest('Capture', { ...original, producer: 'Capture' })).toBe('untrusted-producer');
    expect(service.effective(id)).toBeUndefined();
    expect(service.ingest(capture, original)).toBe('applied');
    expect(service.ingest('Capture', original)).toBe('untrusted-producer');
    expect(service.ingest(capture, { ...original, eventVersion: 2 })).toBe('invalid-event');
  });

  it('deduplicates original and correction deliveries without advancing the effective record twice', () => {
    const service = make();
    expect(service.ingest(capture, original)).toBe('applied');
    expect(service.ingest(capture, original)).toBe('duplicate');
    expect(service.ingest(capture, correction)).toBe('applied');
    expect(service.ingest(capture, correction)).toBe('duplicate');
    expect(service.ingest(capture, { ...correction, eventId: 'another equivalent event' })).toBe('duplicate');
    expect(service.effective(id)).toMatchObject({ revisionNumber: 2, evidenceId: correction.eventId });
  });

  it('detects equivalent content regardless of envelope or payload property order', () => {
    const service = make();
    expect(service.ingest(capture, original)).toBe('applied');
    const same = Object.fromEntries(Object.entries({
      ...original, payload: Object.fromEntries(Object.entries(original.payload).reverse()),
    }).reverse());
    expect(service.ingest(capture, same)).toBe('duplicate');
  });

  it('rejects conflicting event identity reuse and conflicting evidence for the same revision', () => {
    const service = make();
    service.ingest(capture, original);
    service.ingest(capture, correction);
    expect(service.ingest(capture, { ...correction, correlationId: 'different' })).toBe('conflict');
    expect(service.ingest(capture, { ...correction, eventId: 'different',
      payload: { ...correction.payload, suspectedDiseaseId: null } })).toBe('conflict');
    expect(service.effective(id)?.suspectedDiseaseId).toBe('disease-01');
  });

  it('fails explicitly at capacity and retains deduplication evidence', () => {
    const service = make(1);
    expect(service.ingest(capture, original)).toBe('applied');
    expect(service.ingest(capture, correction)).toBe('capacity');
    expect(service.ingest(capture, original)).toBe('duplicate');
    expect(service.effective(id)?.revisionNumber).toBe(1);
  });

  it('requires the original and lets the same gap delivery retry after its predecessor', () => {
    const service = make();
    expect(service.ingest(capture, correction)).toBe('unresolved-gap');
    expect(service.effective(id)).toBeUndefined();
    expect(service.ingest(capture, original)).toBe('applied');
    expect(service.ingest(capture, correction)).toBe('applied');
  });

  it('handles aggregate ordering independently of revision ordinals', () => {
    const service = make();
    expect(service.ingest(capture, original)).toBe('applied');
    expect(service.ingest(capture, third)).toBe('unresolved-gap');
    expect(service.ingest(capture, { ...correction, eventId: 'missing aggregate predecessor',
      payload: { ...correction.payload, previousAggregateVersion: 20 } })).toBe('unresolved-gap');
    expect(service.ingest(capture, correction)).toBe('applied');
    expect(service.ingest(capture, third)).toBe('applied');
    expect(service.effective(id)?.revisionNumber).toBe(3);
    expect(service.ingest(capture, { ...correction, eventId: 'older new delivery' })).toBe('stale');
    expect(service.effective(id)?.revisionNumber).toBe(3);
  });

  it('rejects incorrect revision predecessors and a valid revision reusing an aggregate version', () => {
    const service = make();
    service.ingest(capture, original);
    service.ingest(capture, correction);
    expect(service.ingest(capture, { ...third, eventId: 'wrong revision predecessor',
      payload: { ...third.payload, previousRevisionId: 'wrong' } })).toBe('conflict');
    expect(service.ingest(capture, { ...third, eventId: 'reuse version', aggregateVersion: 27,
      payload: { ...third.payload, previousAggregateVersion: 10 } })).toBe('conflict');
    expect(service.effective(id)?.revisionNumber).toBe(2);
  });

  it('keeps report-cutoff and original scope guards', () => {
    const service = make();
    service.ingest(capture, original);
    expect(service.ingest(capture, { ...correction, eventId: 'future application',
      occurredAt: '2026-10-25T07:30:00Z' })).toBe('after-cutoff');
    expect(service.ingest(capture, { ...correction, eventId: 'scope change',
      payload: { ...correction.payload, divisionId: 'unauthorized' } })).toBe('conflict');
    expect(service.effective(id)?.revisionNumber).toBe(1);
  });
});

describe('Synthetic atomicity and replay', () => {
  it('keeps the previous state visible through failure and permits an identical retry', () => {
    let fail = false;
    let service: SyntheticCaptureIngestion;
    const visible: (number | undefined)[] = [];
    service = make(undefined, () => {
      visible.push(service.effective(id)?.revisionNumber);
      if (fail) throw new Error('Injected pre-commit failure');
    });
    expect(service.ingest(capture, original)).toBe('applied');
    fail = true;
    expect(service.ingest(capture, correction)).toBe('failed');
    expect(service.effective(id)?.revisionNumber).toBe(1);
    fail = false;
    expect(service.ingest(capture, correction)).toBe('applied');
    expect(service.ingest(capture, correction)).toBe('duplicate');
    expect(service.effective(id)?.revisionNumber).toBe(2);
    expect(visible).toEqual([undefined, 1, 1]);
  });

  it('serializes overlapping duplicate deliveries in the same instance', async () => {
    const service = make();
    const deliver = () => Promise.resolve().then(() => service.ingest(capture, original));
    expect(await Promise.all([deliver(), deliver()])).toEqual(['applied', 'duplicate']);
    expect(service.effective(id)?.revisionNumber).toBe(1);
  });

  it('retains both valid updates and rejects an injected reentrant write', async () => {
    let nested: unknown;
    let service: SyntheticCaptureIngestion;
    service = make(undefined, () => { nested = service.ingest(capture, original); });
    const deliver = (event: unknown) => Promise.resolve().then(() => service.ingest(capture, event));
    expect(await Promise.all([deliver(original), deliver(correction)])).toEqual(['applied', 'applied']);
    expect(nested).toBe('failed');
    expect(service.effective(id)?.revisionNumber).toBe(2);
  });

  it('isolates instances and does not expose mutable effective state', () => {
    const one = make();
    const two = make();
    const input = { ...original, payload: { ...original.payload } };
    one.ingest(capture, input);
    input.payload.estateId = 'changed outside the inbox';
    expect(two.effective(id)).toBeUndefined();
    const state = one.effective(id)!;
    expect(Object.isFrozen(state)).toBe(true);
    expect(Reflect.set(state, 'estateId', 'mutated')).toBe(false);
    expect(one.effective(id)?.estateId).toBe(original.payload.estateId);
  });

  it('rebuilds deterministically and accepts duplicate deliveries in replay', () => {
    const one = make();
    const two = make();
    expect(one.replay(capture, [original, correction])).toEqual({
      replaced: true, outcomes: ['applied', 'applied'],
    });
    expect(two.replay(capture, [original, original, correction, correction])).toEqual({
      replaced: true, outcomes: ['applied', 'duplicate', 'applied', 'duplicate'],
    });
    expect(one.effective(id)).toEqual(two.effective(id));
    expect(two.ingest(capture, correction)).toBe('duplicate');
  });

  it.each([
    ['wrong first event', [correction, original], ['unresolved-gap']],
    ['unresolved gap', [original, third], ['applied', 'unresolved-gap']],
    ['conflicting event', [original, { ...original, correlationId: 'different' }], ['applied', 'conflict']],
    ['malformed event', [original, { ...correction, eventVersion: 99 }], ['invalid-event']],
  ] as const)('does not publish a replay with %s', (_, sequence, outcomes) => {
    const service = make();
    expect(service.replay(capture, [original, correction]).replaced).toBe(true);
    expect(service.replay(capture, sequence)).toEqual({ replaced: false, outcomes });
    expect(service.effective(id)?.revisionNumber).toBe(2);
    expect(service.ingest(capture, correction)).toBe('duplicate');
  });

  it('keeps the active projection and inbox when publishing a rebuilt projection fails', () => {
    let fail = false;
    const service = make(undefined, () => { if (fail) throw new Error('Injected rebuild failure'); });
    expect(service.replay(capture, [original, correction]).replaced).toBe(true);
    fail = true;
    expect(service.replay(capture, [original])).toEqual({ replaced: false, outcomes: ['applied', 'failed'] });
    expect(service.effective(id)?.revisionNumber).toBe(2);
    expect(service.ingest(capture, correction)).toBe('duplicate');
  });
});
