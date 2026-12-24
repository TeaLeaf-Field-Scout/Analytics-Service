import { describe, expect, it } from 'vitest';
import { InMemoryCaptureInbox } from '../infrastructure/in-memory-capture-inbox.js';
import {
  PostgresDurableEventInbox,
  type PgQueryResult,
  type PgTransactionClient,
  type PgTransactionRunner,
} from '../infrastructure/postgres-durable-event-inbox.js';
import type { SharedWireEnvelope } from './durable-event-inbox.js';
import {
  SYNTHETIC_CAPTURE_PRODUCER,
  SyntheticCaptureIngestion,
} from './synthetic-capture-ingestion.js';

const CUTOFF = Date.parse('2026-10-25T23:59:59.000Z');

function makeSubmittedEvent(overrides: Partial<SharedWireEnvelope> = {}, payloadOverrides: Record<string, unknown> = {}): SharedWireEnvelope {
  return {
    eventId: 'EVT-CAP-1',
    eventType: 'capture.observation.submitted.v1',
    eventVersion: 1,
    occurredAt: '2026-10-20T08:05:00.000Z',
    correlationId: 'COR-CAP-1',
    aggregateId: 'OBS-100',
    aggregateVersion: 1,
    payload: {
      observationId: 'OBS-100',
      revisionId: 'OBSR-100-1',
      revisionNumber: 1,
      previousRevisionId: null,
      previousAggregateVersion: null,
      estateId: 'EST-1',
      divisionId: 'DIV-1A',
      capturedAt: '2026-10-20T08:00:00.000Z',
      suspectedDiseaseId: 'DIS-1',
      ...payloadOverrides,
    },
    ...overrides,
  };
}

function makeRevisionAppliedEvent(
  overrides: Partial<SharedWireEnvelope> = {},
  payloadOverrides: Record<string, unknown> = {},
): SharedWireEnvelope {
  return {
    eventId: 'EVT-CAP-2',
    eventType: 'capture.revision.applied.v1',
    eventVersion: 1,
    occurredAt: '2026-10-20T09:00:00.000Z',
    correlationId: 'COR-CAP-2',
    aggregateId: 'OBS-100',
    aggregateVersion: 2,
    payload: {
      observationId: 'OBS-100',
      revisionId: 'OBSR-100-2',
      revisionNumber: 2,
      previousRevisionId: 'OBSR-100-1',
      previousAggregateVersion: 1,
      estateId: 'EST-1',
      divisionId: 'DIV-1A',
      capturedAt: '2026-10-20T08:00:00.000Z',
      suspectedDiseaseId: 'DIS-2',
      ...payloadOverrides,
    },
    ...overrides,
  };
}

function createFakePgRunner(): {
  runner: PgTransactionRunner;
  projectionCount: () => number;
  effectiveObservations: Map<string, string | null>;
} {
  let inbox = new Map<string, { payload_sha256: string; outcome: string }>();
  let versions = new Map<string, { current_version: number; predecessor_version: number | null }>();
  let watermarks = new Map<string, { last_event_id: string | null; watermark_cursor: string | null; gap_count: number }>();
  const effectiveObservations = new Map<string, string | null>();
  let appliedCount = 0;

  const runner: PgTransactionRunner = {
    async inTransaction<T>(fn: (tx: PgTransactionClient) => Promise<T>): Promise<T> {
      const snapInbox = new Map(Array.from(inbox.entries(), ([k, v]) => [k, { ...v }]));
      const snapVersions = new Map(Array.from(versions.entries(), ([k, v]) => [k, { ...v }]));
      const snapWatermarks = new Map(Array.from(watermarks.entries(), ([k, v]) => [k, { ...v }]));
      const tx: PgTransactionClient = {
        async query<TRow>(sql: string, params: readonly unknown[] = []): Promise<PgQueryResult<TRow>> {
          if (sql.includes('FROM analytics_ingestion.event_inbox')) {
            const row = snapInbox.get(`${String(params[0])}:${String(params[1])}`);
            return { rows: row ? ([row] as unknown as TRow[]) : [] };
          }
          if (sql.includes('FROM analytics_ingestion.aggregate_versions')) {
            const row = snapVersions.get(`${String(params[0])}:${String(params[1])}:${String(params[2])}`);
            return { rows: row ? ([row] as unknown as TRow[]) : [] };
          }
          if (sql.includes('INSERT INTO analytics_ingestion.event_inbox')) {
            const key = `${String(params[0])}:${String(params[1])}`;
            const prior = snapInbox.get(key);
            if (!prior || prior.outcome === 'version-gap') {
              snapInbox.set(key, {
                payload_sha256: String(params[12]),
                outcome: String(params[13]),
              });
            }
            return { rows: [] };
          }
          if (sql.includes('INSERT INTO analytics_ingestion.aggregate_versions')) {
            snapVersions.set(`${String(params[0])}:${String(params[1])}:${String(params[2])}`, {
              current_version: Number(params[3]),
              predecessor_version: params[4] === null ? null : Number(params[4]),
            });
            return { rows: [] };
          }
          if (sql.includes('INSERT INTO analytics_ingestion.source_watermarks')) {
            const key = `${String(params[0])}:${String(params[1])}`;
            const prior = snapWatermarks.get(key);
            snapWatermarks.set(key, {
              last_event_id: sql.includes('gap_count + 1') ? (prior?.last_event_id ?? null) : String(params[2]),
              watermark_cursor: sql.includes('gap_count + 1') ? (prior?.watermark_cursor ?? null) : String(params[4]),
              gap_count: sql.includes('gap_count + 1')
                ? (prior?.gap_count ?? 0) + 1
                : Math.max(0, (prior?.gap_count ?? 0) - Number(params[8])),
            });
            return { rows: [] };
          }
          throw new Error(`Unexpected SQL: ${sql}`);
        },
      };
      const result = await fn(tx);
      inbox = snapInbox;
      versions = snapVersions;
      watermarks = snapWatermarks;
      if (result && typeof result === 'object' && 'outcome' in result && (result as { outcome: string }).outcome === 'applied') {
        appliedCount += 1;
      }
      return result;
    },
  };

  return { runner, projectionCount: () => appliedCount, effectiveObservations };
}

describe('Gate G3 — Capture envelope dedupe, revisions, privacy allowlist & PG parity', () => {
  it('deduplicates capture.observation.submitted.v1 and updates effective revision on rev>=2 without increasing OBS count', () => {
    const inbox = new InMemoryCaptureInbox(CUTOFF);
    const ingestion = new SyntheticCaptureIngestion(inbox);
    const distinctObservations = new Set<string>();

    const rev1 = makeSubmittedEvent();
    expect(ingestion.ingest(SYNTHETIC_CAPTURE_PRODUCER, rev1)).toBe('applied');
    distinctObservations.add(rev1.aggregateId);

    // At-least-once redelivery of identical eventId is deduplicated
    expect(ingestion.ingest(SYNTHETIC_CAPTURE_PRODUCER, rev1)).toBe('duplicate');
    expect(ingestion.effective('OBS-100')?.revisionNumber).toBe(1);
    expect(ingestion.effective('OBS-100')?.suspectedDiseaseId).toBe('DIS-1');

    // Same eventId with mutated payload is rejected as conflict
    const mutated = makeSubmittedEvent({}, { suspectedDiseaseId: 'DIS-999' });
    expect(ingestion.ingest(SYNTHETIC_CAPTURE_PRODUCER, mutated)).toBe('conflict');
    expect(ingestion.effective('OBS-100')?.suspectedDiseaseId).toBe('DIS-1');

    // rev 2 updates effective projection without incrementing distinct OBS count
    const rev2 = makeRevisionAppliedEvent();
    expect(ingestion.ingest(SYNTHETIC_CAPTURE_PRODUCER, rev2)).toBe('applied');
    distinctObservations.add(rev2.aggregateId);

    expect(distinctObservations.size).toBe(1);
    expect(ingestion.effective('OBS-100')?.revisionNumber).toBe(2);
    expect(ingestion.effective('OBS-100')?.suspectedDiseaseId).toBe('DIS-2');
    expect(ingestion.effective('OBS-100')?.previousRevisionId).toBe('OBSR-100-1');
  });

  it.each(['photoBytes', 'signedUrl', 'latitude', 'longitude', 'gps'])(
    'rejects disallowed privacy/media payload field "%s" in strict Capture envelope parser',
    (forbiddenField) => {
      const inbox = new InMemoryCaptureInbox(CUTOFF);
      const ingestion = new SyntheticCaptureIngestion(inbox);
      const polluted = makeSubmittedEvent({}, { [forbiddenField]: 'redacted-test-value' });

      expect(ingestion.ingest(SYNTHETIC_CAPTURE_PRODUCER, polluted)).toBe('invalid-event');
      expect(ingestion.effective('OBS-100')).toBeUndefined();
    },
  );

  it('maintains outcome parity with PostgresDurableEventInbox.ingestWireEnvelope()', async () => {
    const pg = createFakePgRunner();
    const pgInbox = new PostgresDurableEventInbox(pg.runner, () => '2026-10-20T09:05:00.000Z');
    const memInbox = new InMemoryCaptureInbox(CUTOFF);
    const memIngestion = new SyntheticCaptureIngestion(memInbox);

    const rev1 = makeSubmittedEvent();
    const rev2 = makeRevisionAppliedEvent();

    const meta1 = { producerId: 'capture-service', aggregateType: 'observation', previousAggregateVersion: null };
    const meta2 = { producerId: 'capture-service', aggregateType: 'observation', previousAggregateVersion: 1 };

    const applyPg = (env: { aggregateId: string; payload: unknown }) => {
      const payload = env.payload as { suspectedDiseaseId: string | null };
      pg.effectiveObservations.set(env.aggregateId, payload.suspectedDiseaseId);
    };

    const mem1 = memIngestion.ingest(SYNTHETIC_CAPTURE_PRODUCER, rev1);
    const pg1 = await pgInbox.ingestWireEnvelope(rev1, meta1, 'capture-observations', applyPg);
    expect(pg1.outcome).toBe(mem1);
    expect(pg1.outcome).toBe('applied');

    const memDup = memIngestion.ingest(SYNTHETIC_CAPTURE_PRODUCER, rev1);
    const pgDup = await pgInbox.ingestWireEnvelope(rev1, meta1, 'capture-observations', applyPg);
    expect(pgDup.outcome).toBe(memDup);
    expect(pgDup.outcome).toBe('duplicate');

    const memConflict = memIngestion.ingest(
      SYNTHETIC_CAPTURE_PRODUCER,
      makeSubmittedEvent({}, { suspectedDiseaseId: 'DIS-TAMPER' }),
    );
    const pgConflict = await pgInbox.ingestWireEnvelope(
      makeSubmittedEvent({}, { suspectedDiseaseId: 'DIS-TAMPER' }),
      meta1,
      'capture-observations',
      applyPg,
    );
    expect(pgConflict.outcome).toBe(memConflict);
    expect(pgConflict.outcome).toBe('conflict');

    const mem2 = memIngestion.ingest(SYNTHETIC_CAPTURE_PRODUCER, rev2);
    const pg2 = await pgInbox.ingestWireEnvelope(rev2, meta2, 'capture-observations', applyPg);
    expect(pg2.outcome).toBe(mem2);
    expect(pg2.outcome).toBe('applied');

    // Distinct observation count stays 1; effective suspectedDiseaseId updated to DIS-2 in both adapters
    expect(pg.effectiveObservations.size).toBe(1);
    expect(pg.effectiveObservations.get('OBS-100')).toBe(memIngestion.effective('OBS-100')?.suspectedDiseaseId);
    expect(pg.effectiveObservations.get('OBS-100')).toBe('DIS-2');
    expect(pg.projectionCount()).toBe(2);
  });
});
