import { describe, expect, it } from 'vitest';
import type { EnvelopeRecord, SharedWireEnvelope } from '../application/durable-event-inbox.js';
import {
  PostgresDurableEventInbox,
  type PgQueryResult,
  type PgTransactionClient,
  type PgTransactionRunner,
} from './postgres-durable-event-inbox.js';

interface InboxRow {
  producer_id: string;
  event_id: string;
  aggregate_type: string;
  aggregate_id: string;
  aggregate_version: number;
  payload_sha256: string;
  outcome: string;
  processed_at: string | null;
}

interface VersionRow {
  current_version: number;
  predecessor_version: number | null;
}

interface WatermarkRow {
  last_event_id: string | null;
  watermark_cursor: string | null;
  gap_count: number;
}

function createFakePgRunner(): {
  runner: PgTransactionRunner;
  inbox: Map<string, InboxRow>;
  versions: Map<string, VersionRow>;
  watermarks: Map<string, WatermarkRow>;
} {
  let inbox = new Map<string, InboxRow>();
  let versions = new Map<string, VersionRow>();
  let watermarks = new Map<string, WatermarkRow>();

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
            const producerId = String(params[0]);
            const eventId = String(params[1]);
            const aggregateType = String(params[4]);
            const aggregateId = String(params[5]);
            const aggregateVersion = Number(params[6]);
            const key = `${producerId}:${eventId}`;
            const prior = snapInbox.get(key);
            const versionCollision = Array.from(snapInbox.values()).some(
              (row) =>
                row.producer_id === producerId &&
                row.aggregate_type === aggregateType &&
                row.aggregate_id === aggregateId &&
                row.aggregate_version === aggregateVersion &&
                row.event_id !== eventId,
            );
            if (sql.includes('ON CONFLICT DO NOTHING')) {
              if (!prior && !versionCollision) {
                snapInbox.set(key, {
                  producer_id: producerId,
                  event_id: eventId,
                  aggregate_type: aggregateType,
                  aggregate_id: aggregateId,
                  aggregate_version: aggregateVersion,
                  payload_sha256: String(params[12]),
                  outcome: String(params[13]),
                  processed_at: typeof params[10] === 'string' ? params[10] : null,
                });
              }
              return { rows: [] };
            }
            if (versionCollision) {
              const dupErr = new Error(
                'duplicate key value violates unique constraint "event_inbox_aggregate_version_uq"',
              ) as Error & { code?: string };
              dupErr.code = '23505';
              throw dupErr;
            }
            if (!prior || prior.outcome === 'version-gap') {
              snapInbox.set(key, {
                producer_id: producerId,
                event_id: eventId,
                aggregate_type: aggregateType,
                aggregate_id: aggregateId,
                aggregate_version: aggregateVersion,
                payload_sha256: String(params[12]),
                outcome: String(params[13]),
                processed_at: typeof params[10] === 'string' ? params[10] : null,
              });
            }
            return { rows: [] };
          }
          if (sql.includes('INSERT INTO analytics_ingestion.aggregate_versions')) {
            const key = `${String(params[0])}:${String(params[1])}:${String(params[2])}`;
            snapVersions.set(key, {
              current_version: Number(params[3]),
              predecessor_version: params[4] === null ? null : Number(params[4]),
            });
            return { rows: [] };
          }
          if (sql.includes('INSERT INTO analytics_ingestion.source_watermarks') && sql.includes('gap_count + 1')) {
            const key = `${String(params[0])}:${String(params[1])}`;
            const prior = snapWatermarks.get(key);
            snapWatermarks.set(key, {
              last_event_id: prior?.last_event_id ?? null,
              watermark_cursor: prior?.watermark_cursor ?? null,
              gap_count: (prior?.gap_count ?? 0) + 1,
            });
            return { rows: [] };
          }
          if (sql.includes('INSERT INTO analytics_ingestion.source_watermarks')) {
            const key = `${String(params[0])}:${String(params[1])}`;
            const prior = snapWatermarks.get(key);
            snapWatermarks.set(key, {
              last_event_id: String(params[2]),
              watermark_cursor: String(params[4]),
              gap_count: Math.max(0, (prior?.gap_count ?? 0) - Number(params[8])),
            });
            return { rows: [] };
          }
          throw new Error(`Unexpected SQL in fake runner: ${sql}`);
        },
      };

      const result = await fn(tx);
      inbox = snapInbox;
      versions = snapVersions;
      watermarks = snapWatermarks;
      return result;
    },
  };

  return {
    runner,
    get inbox() {
      return inbox;
    },
    get versions() {
      return versions;
    },
    get watermarks() {
      return watermarks;
    },
  };
}

function makeEnv(overrides: Partial<EnvelopeRecord> = {}): EnvelopeRecord {
  return {
    producerId: 'prod-1',
    eventId: 'evt-1',
    eventType: 'sample.created',
    eventVersion: 1,
    aggregateType: 'sample',
    aggregateId: 'agg-1',
    aggregateVersion: 1,
    previousAggregateVersion: null,
    occurredAt: '2026-10-20T08:00:00Z',
    correlationId: 'corr-1',
    payload: { a: 1 },
    ...overrides,
  };
}

describe('PostgresDurableEventInbox (transactional SQL adapter, no live DB)', () => {
  it('handles applied, duplicate, conflict, stale, version-gap, and gap recovery', async () => {
    const pg = createFakePgRunner();
    const inbox = new PostgresDurableEventInbox(pg.runner, () => '2026-10-20T08:00:05.000Z');

    // Out-of-order v2 arrives first -> version-gap
    const gap = await inbox.ingest(
      makeEnv({ eventId: 'evt-2', aggregateVersion: 2, previousAggregateVersion: 1 }),
      'ds-1',
    );
    expect(gap.outcome).toBe('version-gap');
    expect(pg.watermarks.get('prod-1:ds-1')?.gap_count).toBe(1);
    expect(pg.watermarks.get('prod-1:ds-1')?.watermark_cursor).toBeNull();

    // v1 arrives -> applied
    const v1 = await inbox.ingest(makeEnv(), 'ds-1');
    expect(v1.outcome).toBe('applied');
    expect(pg.versions.get('prod-1:sample:agg-1')?.current_version).toBe(1);

    // Retry v2 -> applied and resolves gap_count to 0
    const v2 = await inbox.ingest(
      makeEnv({ eventId: 'evt-2', aggregateVersion: 2, previousAggregateVersion: 1 }),
      'ds-1',
    );
    expect(v2.outcome).toBe('applied');
    expect(pg.watermarks.get('prod-1:ds-1')?.gap_count).toBe(0);
    expect(pg.watermarks.get('prod-1:ds-1')?.watermark_cursor).toBe('sample:agg-1:2');

    // Exact duplicate -> duplicate
    expect((await inbox.ingest(makeEnv(), 'ds-1')).outcome).toBe('duplicate');

    // Same eventId, different payload -> conflict (never overwrites)
    expect((await inbox.ingest(makeEnv({ payload: { a: 999 } }), 'ds-1')).outcome).toBe('conflict');
    expect(pg.inbox.get('prod-1:evt-1')?.outcome).toBe('applied');

    // Older version with new eventId -> stale
    expect(
      (await inbox.ingest(makeEnv({ eventId: 'evt-stale', aggregateVersion: 1 }), 'ds-1')).outcome,
    ).toBe('stale');
  });

  it('rolls back inbox, version, and watermark atomically when projection throws', async () => {
    const pg = createFakePgRunner();
    const inbox = new PostgresDurableEventInbox(pg.runner);

    const failed = await inbox.ingest(makeEnv(), 'ds-1', () => {
      throw new Error('Projection boom');
    });
    expect(failed.outcome).toBe('failed');
    expect(pg.inbox.size).toBe(0);
    expect(pg.versions.size).toBe(0);
    expect(pg.watermarks.size).toBe(0);
  });

  it('ingests a strict 8-field Master Standard wire envelope', async () => {
    const pg = createFakePgRunner();
    const inbox = new PostgresDurableEventInbox(pg.runner);
    const wire: SharedWireEnvelope = {
      eventId: 'evt-wire-1',
      eventType: 'sample.created',
      eventVersion: 1,
      occurredAt: '2026-10-20T08:00:00Z',
      correlationId: 'corr-wire-1',
      aggregateId: 'agg-w1',
      aggregateVersion: 1,
      payload: { ok: true },
    };

    const res = await inbox.ingestWireEnvelope(
      wire,
      { producerId: 'prod-w', aggregateType: 'sample', previousAggregateVersion: null },
      'ds-w',
    );
    expect(res.outcome).toBe('applied');
    expect(pg.inbox.get('prod-w:evt-wire-1')?.outcome).toBe('applied');
  });

  it('returns stale without hitting unique constraint 23505 when a distinct eventId reuses an applied aggregate_version', async () => {
    const pg = createFakePgRunner();
    const inbox = new PostgresDurableEventInbox(pg.runner, () => '2026-10-20T08:00:05.000Z');

    const v1 = await inbox.ingest(makeEnv({ eventId: 'evt-1', aggregateVersion: 1 }), 'ds-1');
    expect(v1.outcome).toBe('applied');
    const watermarkBefore = { ...pg.watermarks.get('prod-1:ds-1')! };

    const stale = await inbox.ingest(
      makeEnv({ eventId: 'evt-stale-dup-ver', aggregateVersion: 1, payload: { a: 2 } }),
      'ds-1',
    );
    expect(stale.outcome).toBe('stale');
    expect(stale.eventId).toBe('evt-stale-dup-ver');
    expect(pg.inbox.get('prod-1:evt-1')?.outcome).toBe('applied');
    expect(pg.inbox.has('prod-1:evt-stale-dup-ver')).toBe(false);
    expect(pg.versions.get('prod-1:sample:agg-1')?.current_version).toBe(1);
    expect(pg.watermarks.get('prod-1:ds-1')).toEqual(watermarkBefore);
  });
});
