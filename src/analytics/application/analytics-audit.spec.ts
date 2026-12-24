import { AnalyticsReportsService } from './analytics-reports.service.js';
import type { ReportDataset } from './analytics.repository.js';
import {
  comparisonReport,
  freshnessReport,
  bottleneckReport,
} from './detail-reports.js';
import {
  dashboardReport,
  diseaseDistribution,
  estateOverview,
  divisionOverview,
} from './overview-reports.js';
import { createReportContext } from './report-populations.js';
import { parseReportQuery } from './report-query.js';
import { bucketPlan } from '../domain/reporting.js';
import { FixtureAnalyticsRepository } from '../infrastructure/fixture-analytics.repository.js';

const scope = { kind: 'fixture-only' } as const;
const fixture = new FixtureAnalyticsRepository();

function reportQuery(from: string, to: string) {
  return parseReportQuery('suspected-vs-confirmed', {
    period: 'custom',
    from,
    to,
    granularity: 'day',
  });
}

async function edgeDataset(): Promise<ReportDataset> {
  const source = await fixture.readReports({ scope });
  return {
    ...source,
    snapshot: { ...source.snapshot, asOf: '2028-03-01T12:00:00Z' },
    estates: [
      { id: 'estate', name: 'Estate' },
      { id: 'empty', name: 'Empty estate' },
    ],
    divisions: [{ id: 'division', name: 'Division', estateId: 'estate' }],
    catalog: ['1', '2', '107', '401', '803', '951'].map((id) => ({
      id,
      name: 'Disease ' + id,
    })),
    observations: [
      {
        id: 'capture',
        divisionId: 'division',
        status: 'verified',
        suspectedDiseaseId: '803',
        capturedAt: '2028-02-28T18:29:59Z',
        observedOn: '2028-02-29',
      },
      {
        id: 'future',
        divisionId: 'division',
        status: 'submitted',
        suspectedDiseaseId: '803',
        capturedAt: '2028-03-01T12:00:01Z',
        observedOn: '2028-03-01',
      },
    ],
    reviewHistory: [
      {
        observationId: 'capture',
        sequence: 1,
        effectiveOn: '2028-02-28',
        status: 'submitted',
        correctionApprovalPending: false,
      },
      {
        observationId: 'capture',
        sequence: 2,
        effectiveOn: '2028-02-29',
        status: 'resubmitted',
        correctionApprovalPending: true,
      },
      {
        observationId: 'capture',
        sequence: 3,
        effectiveOn: '2028-03-02',
        status: 'verified',
        correctionApprovalPending: false,
      },
    ],
    referrals: [
      {
        id: 'a',
        observationId: 'capture',
        referredOn: '2028-02-28',
        caseId: 'first',
      },
      {
        id: 'b',
        observationId: 'capture',
        referredOn: '2028-02-28',
        caseId: 'second',
      },
      {
        id: 'c',
        observationId: 'capture',
        referredOn: '2028-02-28',
        caseId: null,
      },
      {
        id: 'orphan',
        observationId: 'missing',
        referredOn: '2028-02-28',
        caseId: 'orphan',
      },
    ],
    diagnoses: [
      {
        id: 'valid',
        referralId: 'a',
        diseaseId: '951',
        status: 'confirmed',
        recordedOn: '2028-02-28',
        confirmedOn: '2028-02-28',
        confirmedAt: '2028-02-29T00:00:00+05:30',
      },
      {
        id: 'invalid',
        referralId: 'b',
        diseaseId: '951',
        status: 'confirmed',
        recordedOn: '2028-02-28',
        confirmedOn: '2028-02-29',
        confirmedAt: 'invalid',
      },
      {
        id: 'future',
        referralId: 'b',
        diseaseId: '951',
        status: 'confirmed',
        recordedOn: '2028-02-28',
        confirmedOn: '2028-03-01',
        confirmedAt: '2028-03-01T12:00:01Z',
      },
      {
        id: 'orphan',
        referralId: 'orphan',
        diseaseId: '951',
        status: 'confirmed',
        recordedOn: '2028-02-28',
        confirmedOn: '2028-02-29',
        confirmedAt: '2028-02-29T00:00:01+05:30',
      },
    ],
  };
}

describe('Independent Analytics audit scenarios', () => {
  it('keeps remaining report totals and previews consistent across the public use case', async () => {
    const service = new AnalyticsReportsService(fixture);
    await expect(
      service.read('estates', { sort: 'verified', direction: 'desc' }, scope),
    ).resolves.toMatchObject({
      totals: { verified: 5, confirmedDiagnoses: 2 },
    });
    await expect(
      service.read('divisions', { query: 'no-match' }, scope),
    ).resolves.toMatchObject({ rows: [], estates: [] });
    await expect(
      service.read('observations', { period: '90' }, scope),
    ).resolves.toMatchObject({
      totalObservations: 33,
      trend: { plan: { granularity: 'month' } },
    });
    await expect(
      service.read('diseases', { diseaseId: 'disease-107' }, scope),
    ).resolves.toMatchObject({
      rows: expect.arrayContaining([
        expect.objectContaining({
          id: 'disease-107',
          suspected: 11,
          confirmed: 0,
        }),
      ]),
    });
    await expect(
      service.read('filters', { statuses: 'verified', measure: 'both' }, scope),
    ).resolves.toMatchObject({
      applied: { statuses: ['verified'], measure: 'both' },
    });
    await expect(
      service.read(
        'divisions',
        { estateId: 'est-01', divisionId: 'div-04' },
        scope,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('reports incomplete cutoff, history and catalog facts as unavailable', async () => {
    const source = await edgeDataset();
    const query = reportQuery('2028-02-28', '2028-03-01');
    for (const broken of [
      { ...source, snapshot: { ...source.snapshot, asOf: null } },
      { ...source, snapshot: { ...source.snapshot, asOf: 'invalid' } },
      { ...source, reviewHistory: [] },
      { ...source, catalog: source.catalog.filter(({ id }) => id !== '951') },
    ]) {
      expect(() => createReportContext(broken, scope, query)).toThrow(
        expect.objectContaining({ status: 503 }),
      );
    }
  });

  it('separates leap-day confirmation from capture day and retains distinct referrals', async () => {
    const source = await edgeDataset();
    const query = reportQuery('2028-02-28', '2028-03-01');
    const context = createReportContext(source, scope, query);
    const dashboard = dashboardReport(context, query);
    expect(dashboard).toMatchObject({
      totalObservations: 1,
      awaitingReview: 1,
      reviewed: 0,
      verified: 0,
      reviewRatePercent: 0,
      flagRatePercent: 0,
      confirmedDiagnoses: 1,
      expertReferrals: 3,
      countsByStatus: { resubmitted: 1, verified: 0 },
    });
    const comparison = comparisonReport(context, query, 'audit');
    expect(
      comparison.trend.buckets.map(({ suspected, confirmed, awaiting }) => [
        suspected,
        confirmed,
        awaiting,
      ]),
    ).toEqual([
      [1, 0, 1],
      [0, 1, 0],
      [0, 0, 0],
    ]);
    expect(comparison.diagnoses.rows).toEqual([
      {
        id: 'valid',
        caseId: 'first',
        observationId: 'capture',
        disease: { id: '951', name: 'Disease 951' },
        confirmedAt: '2028-02-28T18:30:00.000Z',
      },
    ]);
    expect(comparison.awaitingDiagnosis.caseIds).toEqual(['second']);
    expect(comparison.unlinkedReferrals.referralIds).toEqual(['c']);
    const distribution = diseaseDistribution(context);
    expect(distribution.rows).toHaveLength(6);
    expect(distribution.rows[4]).toMatchObject({
      id: '803',
      suspected: 1,
      confirmed: 0,
      percentage: 100,
    });
    expect(distribution.rows[5]).toMatchObject({
      id: '951',
      suspected: 0,
      confirmed: 1,
      percentage: 0,
    });
    expect(divisionOverview(context, query).rows[0]).toMatchObject({
      totalObservations: 1,
      topSuspectedDisease: { id: '803' },
    });
    expect(bottleneckReport(context, query, 'audit')).toMatchObject({
      open: 1,
      waitingOverSevenDays: 0,
      averageOpenAgeDays: 2,
      pendingCorrectionApprovals: 1,
      queue: {
        rows: [
          { id: 'capture', ageDays: 2, overdue: false, status: 'resubmitted' },
        ],
      },
    });

    const leapDay = reportQuery('2028-02-29', '2028-02-29');
    expect(
      dashboardReport(createReportContext(source, scope, leapDay), leapDay),
    ).toMatchObject({
      totalObservations: 0,
      reviewRatePercent: 0,
      confirmedDiagnoses: 1,
      expertReferrals: 0,
    });
  });

  it('keeps a permitted estate with no divisions as a zero row', async () => {
    const source = await edgeDataset();
    const authorized = { kind: 'authorized', estateIds: ['empty'] } as const;
    const query = parseReportQuery('estates', { estateId: 'empty' });
    expect(
      estateOverview(createReportContext(source, authorized, query), query)
        .rows,
    ).toMatchObject([
      { id: 'empty', totalObservations: 0, confirmedDiagnoses: 0 },
    ]);
    expect(() =>
      createReportContext(source, { ...authorized, divisionIds: [] }, query),
    ).toThrow('requested reporting scope');
  });

  it('verifies baseline rates, totals and queue age with independent fixture oracles', async () => {
    const source = await fixture.readReports({ scope });
    const query = parseReportQuery('dashboard', {});
    const context = createReportContext(source, scope, query);
    const dashboard = dashboardReport(context, query);
    expect(dashboard).toMatchObject({
      totalObservations: 33,
      verified: 5,
      awaitingReview: 15,
      reviewed: 18,
      flagged: 6,
    });
    expect(dashboard.reviewRatePercent).toBeCloseTo(54.54545);
    expect(dashboard.flagRatePercent).toBeCloseTo(18.18182);
    expect(
      estateOverview(context, query).rows.map(({ id, totalObservations }) => [
        id,
        totalObservations,
      ]),
    ).toEqual([
      ['est-02', 16],
      ['est-01', 17],
    ]);
    expect(bottleneckReport(context, query, 'audit')).toMatchObject({
      open: 15,
      waitingOverSevenDays: 15,
      averageOpenAgeDays: 281 / 15,
    });
  });

  it('labels future or inconsistent source times unknown', async () => {
    const source = await fixture.readReports({ scope });
    const invalid = freshnessReport(
      {
        ...source,
        sources: [
          {
            id: 'future',
            name: 'Future',
            updatedAt: '2026-10-24T18:00:01Z',
            expectedDueAt: '2026-10-25T15:00:00Z',
            frequency: 'Daily',
          },
          {
            id: 'inconsistent',
            name: 'Inconsistent',
            updatedAt: '2026-10-24T17:00:00Z',
            expectedDueAt: '2026-10-24T16:00:00Z',
            frequency: 'Daily',
          },
        ],
      },
      scope,
    );
    expect(invalid.summary).toEqual({
      total: 2,
      fresh: 0,
      delayed: 0,
      unknown: 2,
    });
    expect(invalid.datasets).toMatchObject([
      { updatedAt: null, ageHours: null },
      { ageHours: 1 },
    ]);
  });

  it('clips across a year transition and degrades a long weekly trend', () => {
    expect(
      bucketPlan({ from: '2027-12-31', to: '2028-01-02' }, 'month').buckets,
    ).toMatchObject([
      { start: '2027-12-31', end: '2027-12-31' },
      { start: '2028-01-01', end: '2028-01-02' },
    ]);
    expect(
      bucketPlan({ from: '2020-01-01', to: '2029-12-31' }, 'week').plan,
    ).toMatchObject({
      granularity: 'month',
      reason: 'bucket-limit',
      count: 120,
      chartable: true,
    });
  });

  it.each([undefined, '', 'staging', 'Production', 'production'])(
    'fails closed in mode %s',
    async (mode) => {
      vi.stubEnv('NODE_ENV', mode);
      try {
        await expect(fixture.readReports({ scope })).rejects.toMatchObject({
          status: 503,
        });
        await expect(fixture.readDashboard({ scope })).rejects.toMatchObject({
          status: 503,
        });
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it('rejects cursor reuse across scope and reports', async () => {
    const service = new AnalyticsReportsService(fixture);
    const originalScope = {
      kind: 'authorized',
      estateIds: ['est-01', 'est-02'],
    } as const;
    const first = await service.read(
      'bottlenecks',
      { limit: '1' },
      originalScope,
    );
    if (!('queue' in first)) throw new Error('Expected a bottleneck report');
    const cursor = first.queue.nextCursor;
    expect(cursor).toBeTruthy();
    await expect(
      service.read(
        'bottlenecks',
        { cursor },
        { kind: 'authorized', estateIds: ['est-01'] },
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.read('suspected-vs-confirmed', { cursor }, originalScope),
    ).rejects.toMatchObject({ status: 400 });
  });

  it.each([
    { period: 'custom' },
    { period: 'custom', from: '2030-01-01', to: '2029-01-01' },
    { period: 'custom', from: '2000-01-01', to: '2020-01-01' },
    { period: 'invalid' },
    { from: '2028-02-29' },
    { cursor: 'x'.repeat(2049) },
    { query: 'x'.repeat(101) },
    { limit: '101' },
    { limit: '0' },
    { limit: '1.5' },
    { estateId: ' ' },
    { query: ['duplicate'] },
  ])('rejects invalid report input %#', (query) => {
    expect(() => parseReportQuery('bottlenecks', query)).toThrow(
      'Invalid query field',
    );
  });
});
