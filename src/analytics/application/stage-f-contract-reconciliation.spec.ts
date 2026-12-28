import { describe, expect, it } from 'vitest';
import type { SharedWireEnvelope } from './durable-event-inbox.js';
import {
  CASES_G4_CONTRACT_STATUS,
  CASES_OUTBOX_DEFAULT_LIMIT,
  CASES_OUTBOX_MAX_LIMIT,
  IsolatedUpstreamReconciliationProjector,
  PROHIBITED_CAPTURE_FIELDS,
  UPSTREAM_CONTRACT_STATUS,
  buildCasesOutboxPullQuery,
  resolveHistoricalDiseaseLabel,
  selectPrimaryDiagnosis,
  validateCasesOutboxPullPage,
  validateUnpaginatedCatalogDiseases,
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

describe('Stage F — Capture, Review & Locked Cases Gate G4 contract reconciliation (isolated)', () => {
  it('reconciles Review referral (nullable caseId) -> canonical CaseLinked -> DiagnosisConfirmed (tie-break & immutable v1) -> CaseClosed -> CatalogVersionPublished', () => {
    const projector = new IsolatedUpstreamReconciliationProjector('2026-10-31T23:59:59.000Z');
    expect(projector.contractStatus).toBe(UPSTREAM_CONTRACT_STATUS);
    expect(projector.casesG4ContractStatus).toBe(CASES_G4_CONTRACT_STATUS);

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
      { caseId: 'CASE-100', estateId: 'EST-1', divisionId: 'DIV-1A' },
    );
    expect(
      projector.applyWireEvent(closeEvt, {
        producerId: 'cases-service',
        aggregateType: 'case',
        previousAggregateVersion: 3,
      }).outcome,
    ).toBe('version-gap');

    // 3. Canonical CaseLinked attaches CASE-100 with exact (estateId, divisionId) & linkedAt
    expect(
      projector.applyWireEvent(
        wire('EVT-CASE-1', 'CaseLinked', 'CASE-100', 1, '2026-10-20T09:00:00.000Z', {
          caseId: 'CASE-100',
          referralId: 'REF-100',
          observationId: 'OBS-100',
          estateId: 'EST-1',
          divisionId: 'DIV-1A',
          linkedAt: '2026-10-20T09:00:00.000Z',
        }),
        { producerId: 'cases-service', aggregateType: 'case', previousAggregateVersion: null },
      ).outcome,
    ).toBe('applied');
    expect(projector.getReferral('REF-100')).toMatchObject({
      caseId: 'CASE-100',
      estateId: 'EST-1',
      divisionId: 'DIV-1A',
      linkedAt: '2026-10-20T09:00:00.000Z',
      status: 'linked',
    });

    // 4. Two DiagnosisConfirmed events sharing confirmedAt -> deterministic tie-breaker (confirmedAt DESC, diagnosisId ASC)
    expect(
      projector.applyWireEvent(
        wire('EVT-CASE-2', 'DiagnosisConfirmed', 'CASE-100', 2, '2026-10-21T10:00:00.000Z', {
          diagnosisId: 'DIAG-B',
          caseId: 'CASE-100',
          referralId: 'REF-100',
          observationId: 'OBS-100',
          estateId: 'EST-1',
          divisionId: 'DIV-1A',
          diseaseId: 'DIS-2',
          diseaseName: 'Grey blight (historical)',
          catalogVersionPinned: 3,
          severity: 'moderate',
          recordedBy: 'USR-EXP-1',
          confirmedAt: '2026-10-21T10:00:00.000Z',
        }),
        { producerId: 'cases-service', aggregateType: 'case', previousAggregateVersion: 1 },
      ).outcome,
    ).toBe('applied');
    expect(
      projector.applyWireEvent(
        wire('EVT-CASE-3', 'DiagnosisConfirmed', 'CASE-100', 3, '2026-10-21T10:05:00.000Z', {
          diagnosisId: 'DIAG-A',
          caseId: 'CASE-100',
          referralId: 'REF-100',
          observationId: 'OBS-100',
          estateId: 'EST-1',
          divisionId: 'DIV-1A',
          diseaseId: 'DIS-1',
          catalogVersionPinned: 3,
          severity: 'high',
          recordedBy: 'USR-EXP-1',
          confirmedAt: '2026-10-21T10:00:00.000Z',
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
          referralId: 'REF-100',
          observationId: 'OBS-100',
          estateId: 'EST-1',
          divisionId: 'DIV-1A',
          diseaseId: 'DIS-999',
          catalogVersionPinned: 3,
          severity: 'low',
          recordedBy: 'USR-EXP-1',
          confirmedAt: '2026-10-21T11:00:00.000Z',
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

  it('enforces CaseLinked canonical name, required divisionId, and UTC ISO 8601 linkedAt', () => {
    const projector = new IsolatedUpstreamReconciliationProjector();
    projector.applyWireEvent(
      wire('EVT-REV-2', 'ExpertReviewRequested', 'REF-200', 1, '2026-10-20T08:00:00.000Z', {
        referralId: 'REF-200',
        observationId: 'OBS-200',
        caseId: null,
        estateId: 'EST-2',
      }),
      { producerId: 'review-service', aggregateType: 'referral', previousAggregateVersion: null },
    );

    const casesMeta = { producerId: 'cases-service', aggregateType: 'case', previousAggregateVersion: null };

    // Non-canonical ExpertCaseLinked alias rejected after Gate G4 lock
    expect(
      projector.applyWireEvent(
        wire('EVT-ALIAS', 'ExpertCaseLinked', 'CASE-200', 1, '2026-10-20T09:00:00.000Z', {
          caseId: 'CASE-200',
          referralId: 'REF-200',
          observationId: 'OBS-200',
          estateId: 'EST-2',
          divisionId: 'DIV-2A',
          linkedAt: '2026-10-20T09:00:00.000Z',
        }),
        casesMeta,
      ).outcome,
    ).toBe('invalid-envelope');

    // Missing divisionId rejected
    expect(
      projector.applyWireEvent(
        wire('EVT-NODIV', 'CaseLinked', 'CASE-200', 1, '2026-10-20T09:00:00.000Z', {
          caseId: 'CASE-200',
          referralId: 'REF-200',
          observationId: 'OBS-200',
          estateId: 'EST-2',
          linkedAt: '2026-10-20T09:00:00.000Z',
        }),
        casesMeta,
      ).outcome,
    ).toBe('invalid-envelope');

    // Non-UTC linkedAt rejected
    expect(
      projector.applyWireEvent(
        wire('EVT-BADTIME', 'CaseLinked', 'CASE-200', 1, '2026-10-20T09:00:00.000Z', {
          caseId: 'CASE-200',
          referralId: 'REF-200',
          observationId: 'OBS-200',
          estateId: 'EST-2',
          divisionId: 'DIV-2A',
          linkedAt: '2026-10-20T14:30:00+05:30',
        }),
        casesMeta,
      ).outcome,
    ).toBe('invalid-envelope');

    // Valid exact (estateId, divisionId) + UTC linkedAt succeeds
    expect(
      projector.applyWireEvent(
        wire('EVT-GOOD', 'CaseLinked', 'CASE-200', 1, '2026-10-20T09:00:00.000Z', {
          caseId: 'CASE-200',
          referralId: 'REF-200',
          observationId: 'OBS-200',
          estateId: 'EST-2',
          divisionId: 'DIV-2A',
          linkedAt: '2026-10-20T09:00:00.000Z',
        }),
        casesMeta,
      ).outcome,
    ).toBe('applied');
  });

  it('preserves optional DiagnosisConfirmed.diseaseName safeguard alongside unpaginated DIS-* catalog labels', () => {
    const catalog = validateUnpaginatedCatalogDiseases([
      { diseaseId: 'DIS-001', displayName: 'Blister blight', status: 'active', catalogVersion: 3 },
      { diseaseId: 'DIS-099', displayName: 'Retired leaf curl', status: 'inactive', catalogVersion: 1 },
    ]);

    expect(resolveHistoricalDiseaseLabel({ diseaseId: 'DIS-001', diseaseName: 'Old label' }, catalog)).toBe('Blister blight');
    expect(resolveHistoricalDiseaseLabel({ diseaseId: 'DIS-099', diseaseName: 'Snapshot label' }, catalog)).toBe('Retired leaf curl');
    expect(resolveHistoricalDiseaseLabel({ diseaseId: 'DIS-404', diseaseName: 'Legacy safeguard label' }, catalog)).toBe('Legacy safeguard label');
    expect(resolveHistoricalDiseaseLabel({ diseaseId: 'DIS-404', diseaseName: null }, catalog)).toBe('DIS-404');

    // Reject paginated wrapper objects so inactive historical labels cannot be silently truncated
    expect(() => validateUnpaginatedCatalogDiseases({ items: [], nextCursor: null })).toThrow(/unpaginated array/i);
    expect(() =>
      validateUnpaginatedCatalogDiseases([{ diseaseId: 'BAD-ID', displayName: 'X', status: 'active' }]),
    ).toThrow(/DIS-\*/);
  });

  it('validates Cases outbox pull query and page contracts (default 50, max 100, full replay without after)', () => {
    expect(buildCasesOutboxPullQuery()).toEqual({
      path: '/api/v1/integrations/outbox?limit=50',
      limit: CASES_OUTBOX_DEFAULT_LIMIT,
      after: undefined,
    });
    expect(buildCasesOutboxPullQuery({ after: 'cur-10', limit: CASES_OUTBOX_MAX_LIMIT })).toEqual({
      path: '/api/v1/integrations/outbox?after=cur-10&limit=100',
      limit: 100,
      after: 'cur-10',
    });
    expect(() => buildCasesOutboxPullQuery({ limit: 101 })).toThrow(/between 1 and 100/);
    expect(() => buildCasesOutboxPullQuery({ limit: 0 })).toThrow(/between 1 and 100/);
    expect(() => buildCasesOutboxPullQuery({ after: '   ' })).toThrow(/non-empty/);

    const validPage = validateCasesOutboxPullPage({
      items: [wire('EVT-1', 'CaseLinked', 'CASE-1', 1, '2026-10-20T09:00:00Z', {})],
      nextCursor: 'cur-1',
      hasMore: true,
    });
    expect(validPage.items).toHaveLength(1);
    expect(validPage.hasMore).toBe(true);

    expect(() => validateCasesOutboxPullPage({ items: [], nextCursor: null, hasMore: true })).toThrow(/non-null nextCursor/);
    expect(() => validateCasesOutboxPullPage({ items: 'bad', nextCursor: null, hasMore: false })).toThrow(/array/);
    expect(() =>
      validateCasesOutboxPullPage({ items: Array.from({ length: 101 }, () => ({})), nextCursor: null, hasMore: false }),
    ).toThrow(/at most 100/);
  });

  it('orders confirmed diagnoses deterministically by confirmedAt DESC, diagnosisId ASC', () => {
    const base = {
      caseId: 'CASE-1',
      referralId: 'REF-1',
      observationId: 'OBS-1',
      estateId: 'EST-1',
      divisionId: 'DIV-1',
      diseaseName: null,
      catalogVersionPinned: 1,
      severity: 'low',
      recordedBy: 'USR-1',
      immutableV1: true as const,
    };
    const winner = selectPrimaryDiagnosis([
      { ...base, diagnosisId: 'DIAG-02', diseaseId: 'DIS-1', confirmedAt: '2026-10-20T09:00:00Z' },
      { ...base, diagnosisId: 'DIAG-03', diseaseId: 'DIS-2', confirmedAt: '2026-10-21T09:00:00Z' },
      { ...base, diagnosisId: 'DIAG-01', diseaseId: 'DIS-3', confirmedAt: '2026-10-21T09:00:00Z' },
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
        caseId: 'CASE-9',
        referralId: 'REF-9',
        observationId: 'OBS-9',
        estateId: 'EST-1',
        divisionId: 'DIV-1',
        linkedAt: '2026-10-20T09:00:00.000Z',
      }),
      { producerId: 'cases-service', aggregateType: 'case', previousAggregateVersion: null },
      'cases',
    );
    expect(first.outcome).toBe('applied');

    const stale = await pgInbox.ingestWireEnvelope(
      wire('EVT-CASE-STALE', 'CaseLinked', 'CASE-9', 1, '2026-10-20T09:05:00.000Z', {
        caseId: 'CASE-9',
        referralId: 'REF-9',
        observationId: 'OBS-9',
        estateId: 'EST-1',
        divisionId: 'DIV-1',
        linkedAt: '2026-10-20T09:00:00.000Z',
      }),
      { producerId: 'cases-service', aggregateType: 'case', previousAggregateVersion: null },
      'cases',
    );
    expect(stale.outcome).toBe('stale');
  });
});
