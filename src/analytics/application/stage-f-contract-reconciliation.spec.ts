import { describe, expect, it } from 'vitest';
import type { SharedWireEnvelope } from './durable-event-inbox.js';
import {
  IsolatedUpstreamReconciliationProjector,
  PROHIBITED_CAPTURE_FIELDS,
  UPSTREAM_CONTRACT_STATUS,
  selectPrimaryDiagnosis,
} from './upstream-contract-reconciliation.js';
import {
  PostgresDurableEventInbox,
  type PgQueryResult,
  type PgTransactionClient,
  type PgTransactionRunner,
} from '../infrastructure/postgres-durable-event-inbox.js';

function wire(
  eventId: string,
  eventType: string,
  aggregateId: string,
  aggregateVersion: number,
  occurredAt: string,
  payload: Record<string, unknown>,
): SharedWireEnvelope {
  return {
    eventId,
    eventType,
    eventVersion: 1,
    occurredAt,
    correlationId: `COR-${eventId}`,
    aggregateId,
    aggregateVersion,
    payload,
  };
}

function createFakePgRunner(): PgTransactionRunner {
  let inbox = new Map<string, { producer_id: string; event_id: string; aggregate_type: string; aggregate_id: string; aggregate_version: number; payload_sha256: string; outcome: string }>();
  let versions = new Map<string, { current_version: number }>();
  let watermarks = new Map<string, { gap_count: number }>();

  return {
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
            const collision = Array.from(snapInbox.values()).some(
              (r) =>
                r.producer_id === producerId &&
                r.aggregate_type === aggregateType &&
                r.aggregate_id === aggregateId &&
                r.aggregate_version === aggregateVersion &&
                r.event_id !== eventId,
            );
            if (sql.includes('ON CONFLICT DO NOTHING')) {
              if (!snapInbox.has(`${producerId}:${eventId}`) && !collision) {
                snapInbox.set(`${producerId}:${eventId}`, {
                  producer_id: producerId,
                  event_id: eventId,
                  aggregate_type: aggregateType,
                  aggregate_id: aggregateId,
                  aggregate_version: aggregateVersion,
                  payload_sha256: String(params[12]),
                  outcome: String(params[13]),
                });
              }
              return { rows: [] };
            }
            if (collision) {
              const err = new Error('event_inbox_aggregate_version_uq') as Error & { code?: string };
              err.code = '23505';
              throw err;
            }
            const key = `${producerId}:${eventId}`;
            const prior = snapInbox.get(key);
            if (!prior || prior.outcome === 'version-gap') {
              snapInbox.set(key, {
                producer_id: producerId,
                event_id: eventId,
                aggregate_type: aggregateType,
                aggregate_id: aggregateId,
                aggregate_version: aggregateVersion,
                payload_sha256: String(params[12]),
                outcome: String(params[13]),
              });
            }
            return { rows: [] };
          }
          if (sql.includes('INSERT INTO analytics_ingestion.aggregate_versions')) {
            snapVersions.set(`${String(params[0])}:${String(params[1])}:${String(params[2])}`, {
              current_version: Number(params[3]),
            });
            return { rows: [] };
          }
          if (sql.includes('INSERT INTO analytics_ingestion.source_watermarks')) {
            const key = `${String(params[0])}:${String(params[1])}`;
            const prior = snapWatermarks.get(key);
            snapWatermarks.set(key, {
              gap_count: sql.includes('gap_count + 1')
                ? (prior?.gap_count ?? 0) + 1
                : Math.max(0, (prior?.gap_count ?? 0) - Number(params[8])),
            });
            return { rows: [] };
          }
          throw new Error(`Unexpected SQL: ${sql}`);
        },
      };
      const out = await fn(tx);
      inbox = snapInbox;
      versions = snapVersions;
      watermarks = snapWatermarks;
      return out;
    },
  };
}

describe('Stage F — Capture, Review & Cases Gate G4 contract reconciliation (isolated)', () => {
  it('reconciles Review referral (nullable caseId) -> CaseLinked -> DiagnosisConfirmed (tie-break & immutable v1) -> CaseClosed -> CatalogVersionPublished', () => {
    const projector = new IsolatedUpstreamReconciliationProjector('2026-10-31T23:59:59.000Z');
    expect(projector.contractStatus).toBe(UPSTREAM_CONTRACT_STATUS);

    // 1. Review initiates referral with nullable caseId
    const reviewEvt = wire(
      'EVT-REV-1',
      'ExpertReviewRequested',
      'REF-100',
      1,
      '2026-10-20T08:00:00.000Z',
      { referralId: 'REF-100', observationId: 'OBS-100', caseId: null, estateId: 'EST-1' },
    );
    expect(
      projector.applyWireEvent(reviewEvt, {
        producerId: 'review-service',
        aggregateType: 'referral',
        previousAggregateVersion: null,
      }).outcome,
    ).toBe('applied');
    expect(projector.getReferral('REF-100')).toMatchObject({
      caseId: null,
      status: 'awaiting_case_link',
    });

    // Duplicate & conflict checks on Review event
    expect(
      projector.applyWireEvent(reviewEvt, {
        producerId: 'review-service',
        aggregateType: 'referral',
        previousAggregateVersion: null,
      }).outcome,
    ).toBe('duplicate');
    expect(
      projector.applyWireEvent(
        wire('EVT-REV-1', 'ExpertReviewRequested', 'REF-100', 1, '2026-10-20T08:00:00.000Z', {
          referralId: 'REF-100',
          observationId: 'OBS-DIFFERENT',
          caseId: null,
          estateId: 'EST-1',
        }),
        { producerId: 'review-service', aggregateType: 'referral', previousAggregateVersion: null },
      ).outcome,
    ).toBe('conflict');

    // 2. Out-of-order CaseClosed before CaseLinked -> version-gap
    const closeEvt = wire(
      'EVT-CASE-4',
      'CaseClosed',
      'CASE-100',
      4,
      '2026-10-22T12:00:00.000Z',
      { caseId: 'CASE-100', estateId: 'EST-1' },
    );
    expect(
      projector.applyWireEvent(closeEvt, {
        producerId: 'cases-service',
        aggregateType: 'case',
        previousAggregateVersion: 3,
      }).outcome,
    ).toBe('version-gap');

    // 3. CaseLinked attaches CASE-100
    expect(
      projector.applyWireEvent(
        wire('EVT-CASE-1', 'CaseLinked', 'CASE-100', 1, '2026-10-20T09:00:00.000Z', {
          referralId: 'REF-100',
          caseId: 'CASE-100',
          estateId: 'EST-1',
        }),
        { producerId: 'cases-service', aggregateType: 'case', previousAggregateVersion: null },
      ).outcome,
    ).toBe('applied');
    expect(projector.getReferral('REF-100')).toMatchObject({ caseId: 'CASE-100', status: 'linked' });

    // 4. Two DiagnosisConfirmed events sharing confirmedAt -> deterministic tie-breaker (confirmedAt DESC, diagnosisId ASC)
    expect(
      projector.applyWireEvent(
        wire('EVT-CASE-2', 'DiagnosisConfirmed', 'CASE-100', 2, '2026-10-21T10:00:00.000Z', {
          diagnosisId: 'DIAG-B',
          caseId: 'CASE-100',
          diseaseId: 'DIS-2',
          catalogVersion: 3,
          confirmedAt: '2026-10-21T10:00:00.000Z',
          estateId: 'EST-1',
        }),
        { producerId: 'cases-service', aggregateType: 'case', previousAggregateVersion: 1 },
      ).outcome,
    ).toBe('applied');
    expect(
      projector.applyWireEvent(
        wire('EVT-CASE-3', 'DiagnosisConfirmed', 'CASE-100', 3, '2026-10-21T10:05:00.000Z', {
          diagnosisId: 'DIAG-A',
          caseId: 'CASE-100',
          diseaseId: 'DIS-1',
          catalogVersion: 3,
          confirmedAt: '2026-10-21T10:00:00.000Z',
          estateId: 'EST-1',
        }),
        { producerId: 'cases-service', aggregateType: 'case', previousAggregateVersion: 2 },
      ).outcome,
    ).toBe('applied');

    expect(projector.getPrimaryDiagnosisForCase('CASE-100')?.diagnosisId).toBe('DIAG-A');

    // Immutable v1 posture: new event reusing DIAG-A is rejected as conflict
    expect(
      projector.applyWireEvent(
        wire('EVT-CASE-3B', 'DiagnosisConfirmed', 'CASE-100', 4, '2026-10-21T11:00:00.000Z', {
          diagnosisId: 'DIAG-A',
          caseId: 'CASE-100',
          diseaseId: 'DIS-999',
          catalogVersion: 3,
          confirmedAt: '2026-10-21T11:00:00.000Z',
          estateId: 'EST-1',
        }),
        { producerId: 'cases-service', aggregateType: 'case', previousAggregateVersion: 3 },
      ).outcome,
    ).toBe('conflict');

    // 5. Replay CaseClosed now that v3 is applied
    expect(
      projector.applyWireEvent(closeEvt, {
        producerId: 'cases-service',
        aggregateType: 'case',
        previousAggregateVersion: 3,
      }).outcome,
    ).toBe('applied');
    expect(projector.getReferral('REF-100')?.status).toBe('closed');

    // 6. CatalogVersionPublished
    expect(
      projector.applyWireEvent(
        wire('EVT-CAT-1', 'CatalogVersionPublished', 'CAT-DISEASES', 1, '2026-10-20T07:00:00.000Z', {
          catalogId: 'CAT-DISEASES',
          version: 3,
        }),
        { producerId: 'cases-service', aggregateType: 'catalog', previousAggregateVersion: null },
      ).outcome,
    ).toBe('applied');
    expect(projector.getCatalogVersion('CAT-DISEASES', 3)).toMatchObject({ catalogId: 'CAT-DISEASES', version: 3 });
  });

  it('orders confirmed diagnoses deterministically by confirmedAt DESC, diagnosisId ASC', () => {
    const winner = selectPrimaryDiagnosis([
      { diagnosisId: 'DIAG-02', caseId: 'CASE-1', observationId: 'OBS-1', diseaseId: 'DIS-1', catalogVersion: 1, confirmedAt: '2026-10-20T09:00:00Z', immutableV1: true },
      { diagnosisId: 'DIAG-03', caseId: 'CASE-1', observationId: 'OBS-1', diseaseId: 'DIS-2', catalogVersion: 1, confirmedAt: '2026-10-21T09:00:00Z', immutableV1: true },
      { diagnosisId: 'DIAG-01', caseId: 'CASE-1', observationId: 'OBS-1', diseaseId: 'DIS-3', catalogVersion: 1, confirmedAt: '2026-10-21T09:00:00Z', immutableV1: true },
    ]);
    expect(winner?.diagnosisId).toBe('DIAG-01');
  });

  it.each(PROHIBITED_CAPTURE_FIELDS)('rejects prohibited Capture field "%s" inside Stage F reconciliation', (field) => {
    const projector = new IsolatedUpstreamReconciliationProjector();
    const res = projector.applyWireEvent(
      wire('EVT-BAD', 'ExpertReviewRequested', 'REF-BAD', 1, '2026-10-20T08:00:00.000Z', {
        referralId: 'REF-BAD',
        observationId: 'OBS-BAD',
        caseId: null,
        [field]: 'sensitive-value',
      }),
      { producerId: 'review-service', aggregateType: 'referral', previousAggregateVersion: null },
    );
    expect(res.outcome).toBe('invalid-envelope');
  });

  it('rejects events past explicit snapshot cutoff and maintains PostgresDurableEventInbox stale parity', async () => {
    const projector = new IsolatedUpstreamReconciliationProjector('2026-10-20T12:00:00.000Z');
    const afterCutoff = projector.applyWireEvent(
      wire('EVT-LATE', 'CatalogVersionPublished', 'CAT-1', 1, '2026-10-21T00:00:00.000Z', {
        catalogId: 'CAT-1',
        version: 1,
      }),
      { producerId: 'cases-service', aggregateType: 'catalog', previousAggregateVersion: null },
    );
    expect(afterCutoff.reason).toContain('snapshot cutoff');

    const pgInbox = new PostgresDurableEventInbox(createFakePgRunner(), () => '2026-10-20T10:00:00.000Z');
    const first = await pgInbox.ingestWireEnvelope(
      wire('EVT-CASE-1', 'CaseLinked', 'CASE-9', 1, '2026-10-20T09:00:00.000Z', {
        referralId: 'REF-9',
        caseId: 'CASE-9',
        estateId: 'EST-1',
      }),
      { producerId: 'cases-service', aggregateType: 'case', previousAggregateVersion: null },
      'cases',
    );
    expect(first.outcome).toBe('applied');

    const stale = await pgInbox.ingestWireEnvelope(
      wire('EVT-CASE-STALE', 'CaseLinked', 'CASE-9', 1, '2026-10-20T09:05:00.000Z', {
        referralId: 'REF-9',
        caseId: 'CASE-9',
        estateId: 'EST-1',
      }),
      { producerId: 'cases-service', aggregateType: 'case', previousAggregateVersion: null },
      'cases',
    );
    expect(stale.outcome).toBe('stale');
  });
});
