import { AnalyticsReportsService } from './analytics-reports.service.js';
import { selectBottleneckDiagnosis } from './detail-reports.js';
import type {
  AnalyticsRepository,
  ReportDataset,
} from './analytics.repository.js';
import { FixtureAnalyticsRepository } from '../infrastructure/fixture-analytics.repository.js';
import { bucketPlan, reportingDay } from '../domain/reporting.js';
import { queueStats } from '../domain/report-aggregates.js';

const fixtureScope = { kind: 'fixture-only' } as const;

describe('Analytics report use cases', () => {
  const fixture = new FixtureAnalyticsRepository();
  const reports = new AnalyticsReportsService(fixture);

  it('uses stable Colombo days and clipped Monday-based weeks and months', () => {
    expect(reportingDay('2026-10-23T18:30:00Z')).toBe('2026-10-24');
    expect(
      bucketPlan({ from: '2026-10-03', to: '2026-10-06' }, 'week').buckets,
    ).toMatchObject([
      { start: '2026-10-03', end: '2026-10-04' },
      { start: '2026-10-05', end: '2026-10-06' },
    ]);
    expect(
      bucketPlan({ from: '2026-09-30', to: '2026-10-01' }, 'month').buckets,
    ).toHaveLength(2);
    expect(
      bucketPlan({ from: '2026-01-01', to: '2026-10-01' }, 'day').plan,
    ).toMatchObject({ granularity: 'week', reason: 'daily-limit' });
  });

  it('keeps seven days on time and includes resubmissions in the review queue', () => {
    expect(
      queueStats([
        { status: 'submitted', ageDays: 7 },
        { status: 'resubmitted', ageDays: 8 },
        { status: 'verified', ageDays: 50 },
      ]),
    ).toEqual({ open: 2, waitingOverSevenDays: 1, averageOpenAgeDays: 7.5 });
  });

  it('excludes unauthorized divisions and private metadata at the adapter boundary', async () => {
    const scope = {
      kind: 'authorized',
      estateIds: ['est-02'],
      divisionIds: ['div-01', 'div-04'],
    } as const;
    const source = await fixture.readReports({ scope });
    expect(source.divisions.map(({ id }) => id)).toEqual(['div-04']);
    expect(source.diagnoses.map(({ id }) => id)).toEqual(['diag-01']);
    expect(source.sources).toEqual([]);
    expect(source.observations.every(Object.isFrozen)).toBe(true);
    expect(Object.isFrozen(source.reviewHistory)).toBe(true);
    expect(source.reviewHistory.every(Object.isFrozen)).toBe(true);
    await expect(reports.read('freshness', {}, scope)).resolves.toMatchObject({
      checkedAt: null,
      datasets: [],
      lastFullRefreshAt: null,
    });
  });

  it('reapplies trusted scope even when a substituted adapter returns wider data', async () => {
    const full = await fixture.readReports({ scope: fixtureScope });
    const repository: AnalyticsRepository = {
      readDashboard: (request) => fixture.readDashboard(request),
      readReports: async () => full,
    };
    const service = new AnalyticsReportsService(repository);
    const scope = {
      kind: 'authorized',
      estateIds: ['est-01'],
      divisionIds: ['div-01'],
    } as const;
    await expect(service.read('filters', {}, scope)).resolves.toMatchObject({
      options: { estates: [{ id: 'est-01' }], divisions: [{ id: 'div-01' }] },
      rows: [{ id: 'div-01', confirmedDiagnoses: 0 }],
    });
    await expect(
      service.read('observations', { estateId: 'est-02' }, scope),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.read('dashboard', {}, { kind: 'authorized', estateIds: [] }),
    ).resolves.toMatchObject({
      totalObservations: 0,
      confirmedDiagnoses: 0,
      reviewRatePercent: 0,
      flagRatePercent: 0,
    });
  });

  it('deduplicates identical source facts at observation, referral and diagnosis grain', async () => {
    const source = await fixture.readReports({ scope: fixtureScope });
    const duplicate: ReportDataset = {
      ...source,
      observations: [...source.observations, ...source.observations],
      referrals: [...source.referrals, ...source.referrals],
      diagnoses: [...source.diagnoses, ...source.diagnoses],
    };
    expect(Object.isFrozen(source)).toBe(true);
    const report = await new AnalyticsReportsService({
      readReports: async () => duplicate,
      readDashboard: (request) => fixture.readDashboard(request),
    }).read('dashboard', {}, fixtureScope);
    expect(report).toMatchObject({
      totalObservations: 33,
      verified: 5,
      awaitingReview: 15,
      confirmedDiagnoses: 2,
      expertReferrals: 6,
      countsByStatus: { resubmitted: 1 },
    });
  });

  it('counts an effective observation once while its correction awaits approval', async () => {
    const baseline = await fixture.readReports({ scope: fixtureScope });
    const effectiveObservation = {
      id: 'obs-01',
      divisionId: 'div-01',
      observedOn: '2026-10-16',
      capturedAt: '2026-10-16T06:30:00Z',
      suspectedDiseaseId: 'disease-01',
      status: 'submitted',
    } as const;
    const initialReview = {
      observationId: effectiveObservation.id,
      sequence: 1,
      effectiveOn: effectiveObservation.observedOn,
      status: 'submitted',
      correctionApprovalPending: false,
    } as const;

    // Initial effectiveness is a synthetic assumption. Review events track the
    // pending correction while the report keeps the original capture facts.
    const dataset: ReportDataset = {
      ...baseline,
      estates: baseline.estates.filter(({ id }) => id === 'est-01'),
      divisions: baseline.divisions.filter(
        ({ id }) => id === 'div-01' || id === 'div-02',
      ),
      observations: [
        effectiveObservation,
        {
          id: 'obs-02',
          divisionId: 'div-02',
          observedOn: '2026-10-17',
          capturedAt: '2026-10-17T06:30:00Z',
          suspectedDiseaseId: 'disease-02',
          status: 'submitted',
        },
      ],
      diagnoses: [],
      referrals: [],
      reviewHistory: [
        initialReview,
        {
          ...initialReview,
          sequence: 2,
          effectiveOn: '2026-10-17',
          status: 'correction_requested',
        },
        {
          ...initialReview,
          sequence: 3,
          effectiveOn: '2026-10-18',
          status: 'resubmitted',
          correctionApprovalPending: true,
        },
        {
          ...initialReview,
          observationId: 'obs-02',
          effectiveOn: '2026-10-17',
        },
      ],
    };
    const service = new AnalyticsReportsService({
      readDashboard: (request) => fixture.readDashboard(request),
      readReports: async () => dataset,
    });
    const scope = {
      kind: 'authorized',
      estateIds: ['est-01'],
      divisionIds: ['div-01'],
    } as const;
    const query = { period: '30' };

    await expect(service.read('dashboard', query, scope)).resolves.toMatchObject({
      totalObservations: 1,
      awaitingReview: 1,
      countsByStatus: { resubmitted: 1, submitted: 0 },
    });
    await expect(
      service.read('observations', { ...query, estateId: 'est-01' }, scope),
    ).resolves.toMatchObject({ totalObservations: 1 });
    await expect(
      service.read('filters', query, scope),
    ).resolves.toMatchObject({
      options: { estates: [{ id: 'est-01' }], divisions: [{ id: 'div-01' }] },
      rows: [{ id: 'div-01' }],
    });
    await expect(
      service.read('observations', { ...query, divisionId: 'div-02' }, scope),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(
      service.read('bottlenecks', { ...query, divisionId: 'div-01' }, scope),
    ).resolves.toMatchObject({
      pendingCorrectionApprovals: 1,
      open: 1,
      waitingOverSevenDays: 1,
      averageOpenAgeDays: 8,
      queue: {
        rows: [
          {
            id: effectiveObservation.id,
            capturedAt: '2026-10-16T06:30:00.000Z',
            status: 'resubmitted',
            suspectedDisease: { id: 'disease-01' },
            overdue: true,
          },
        ],
      },
    });
  });

  it('blocks unrestricted fixture reads in production mode', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      await expect(
        reports.read('dashboard', {}, fixtureScope),
      ).rejects.toMatchObject({
        status: 503,
        code: 'ANALYTICS_UNAVAILABLE',
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('applies invalidatedAt cutoff semantics and enforces diagnosis caseId consistency', async () => {
    const baseline = await fixture.readReports({ scope: fixtureScope });
    const obs = {
      id: 'obs-cut',
      divisionId: 'div-01',
      observedOn: '2026-10-16',
      capturedAt: '2026-10-16T06:30:00Z',
      suspectedDiseaseId: 'disease-01',
      status: 'referred' as const,
    };
    const referral = {
      id: 'ref-cut',
      observationId: 'obs-cut',
      referredOn: '2026-10-17',
      caseId: 'case-cut',
      awaitingDiagnosis: false,
    };
    const baseDataset: ReportDataset = {
      ...baseline,
      snapshot: { ...baseline.snapshot, asOf: '2026-10-24T15:00:00.000Z' },
      observations: [obs],
      referrals: [referral],
      cases: [
        {
          id: 'case-cut',
          referralId: 'ref-cut',
          linkedAt: '2026-10-17T08:00:00.000Z',
          status: 'diagnosed',
        },
      ],
      reviewHistory: [
        {
          observationId: 'obs-cut',
          sequence: 1,
          effectiveOn: '2026-10-17',
          status: 'referred',
          correctionApprovalPending: false,
        },
      ],
      diagnoses: [
        {
          id: 'diag-invalidated-at-cutoff',
          referralId: 'ref-cut',
          caseId: 'case-cut',
          diseaseId: 'disease-01',
          recordedOn: '2026-10-18',
          confirmedOn: '2026-10-19',
          confirmedAt: '2026-10-19T08:00:00.000Z',
          invalidatedAt: '2026-10-24T15:00:00.000Z',
          status: 'confirmed',
        },
        {
          id: 'diag-invalidated-before',
          referralId: 'ref-cut',
          caseId: 'case-cut',
          diseaseId: 'disease-01',
          recordedOn: '2026-10-18',
          confirmedOn: '2026-10-19',
          confirmedAt: '2026-10-19T09:00:00.000Z',
          invalidatedAt: '2026-10-23T00:00:00.000Z',
          status: 'confirmed',
        },
        {
          id: 'diag-invalidated-bad',
          referralId: 'ref-cut',
          caseId: 'case-cut',
          diseaseId: 'disease-01',
          recordedOn: '2026-10-18',
          confirmedOn: '2026-10-19',
          confirmedAt: '2026-10-19T10:00:00.000Z',
          invalidatedAt: 'not-a-timestamp',
          status: 'confirmed',
        },
        {
          id: 'diag-valid-future-invalidation',
          referralId: 'ref-cut',
          caseId: 'case-cut',
          diseaseId: 'disease-02',
          recordedOn: '2026-10-18',
          confirmedOn: '2026-10-20',
          confirmedAt: '2026-10-20T08:00:00.000Z',
          invalidatedAt: '2026-10-25T00:00:00.000Z',
          status: 'confirmed',
        },
        {
          id: 'diag-valid-null-invalidation',
          referralId: 'ref-cut',
          caseId: 'case-cut',
          diseaseId: 'disease-01',
          recordedOn: '2026-10-18',
          confirmedOn: '2026-10-21',
          confirmedAt: '2026-10-21T08:00:00.000Z',
          invalidatedAt: null,
          status: 'confirmed',
        },
      ],
    };

    const svc = new AnalyticsReportsService({
      readDashboard: (request) => fixture.readDashboard(request),
      readReports: async () => baseDataset,
    });
    const comparison = (await svc.read('suspected-vs-confirmed', { period: '30' }, fixtureScope)) as {
      confirmedDiagnoses: number;
      diagnoses: { rows: { id: string }[] };
    };
    expect(comparison.confirmedDiagnoses).toBe(2);
    expect(comparison.diagnoses.rows.map((r) => r.id).sort()).toEqual([
      'diag-valid-future-invalidation',
      'diag-valid-null-invalidation',
    ]);

    const mismatchedSvc = new AnalyticsReportsService({
      readDashboard: (request) => fixture.readDashboard(request),
      readReports: async () => ({
        ...baseDataset,
        diagnoses: [
          {
            ...baseDataset.diagnoses[4],
            caseId: 'case-wrong',
          },
        ],
      }),
    });
    await expect(
      mismatchedSvc.read('dashboard', { period: '30' }, fixtureScope),
    ).rejects.toMatchObject({ status: 503, code: 'ANALYTICS_UNAVAILABLE' });
  });

  it('selects bottleneck diagnosis deterministically using provisional confirmedAt DESC, id ASC ordering', () => {
    const entries = [
      { id: 'diag-b', observationId: 'obs-1', confirmedAt: '2026-10-22T08:00:00.000Z' },
      { id: 'diag-bad', observationId: 'obs-1', confirmedAt: 'invalid-date' },
      { id: 'diag-old', observationId: 'obs-1', confirmedAt: '2026-10-20T08:00:00.000Z' },
      { id: 'diag-a', observationId: 'obs-1', confirmedAt: '2026-10-22T08:00:00.000Z' },
      { id: 'diag-other', observationId: 'obs-2', confirmedAt: '2026-10-24T08:00:00.000Z' },
    ];
    expect(selectBottleneckDiagnosis(entries, 'obs-1')?.id).toBe('diag-a');
    expect(selectBottleneckDiagnosis([...entries].reverse(), 'obs-1')?.id).toBe('diag-a');
    expect(selectBottleneckDiagnosis(entries, 'obs-missing')).toBeNull();
  });

  it('returns the deterministic latest diagnosis in bottleneckReport independent of input order and excludes invalidated ones', async () => {
    const baseline = await fixture.readReports({ scope: fixtureScope });
    const diagnoses = [
      {
        id: 'diag-early',
        referralId: 'ref-bn',
        caseId: 'case-bn',
        diseaseId: 'disease-01',
        recordedOn: '2026-10-18',
        confirmedOn: '2026-10-19',
        confirmedAt: '2026-10-19T08:00:00.000Z',
        invalidatedAt: null,
        status: 'confirmed' as const,
      },
      {
        id: 'diag-latest-b',
        referralId: 'ref-bn',
        caseId: 'case-bn',
        diseaseId: 'disease-02',
        recordedOn: '2026-10-18',
        confirmedOn: '2026-10-21',
        confirmedAt: '2026-10-21T08:00:00.000Z',
        invalidatedAt: null,
        status: 'confirmed' as const,
      },
      {
        id: 'diag-latest-a',
        referralId: 'ref-bn',
        caseId: 'case-bn',
        diseaseId: 'disease-01',
        recordedOn: '2026-10-18',
        confirmedOn: '2026-10-21',
        confirmedAt: '2026-10-21T08:00:00.000Z',
        invalidatedAt: null,
        status: 'confirmed' as const,
      },
      {
        id: 'diag-newest-invalidated',
        referralId: 'ref-bn',
        caseId: 'case-bn',
        diseaseId: 'disease-02',
        recordedOn: '2026-10-18',
        confirmedOn: '2026-10-23',
        confirmedAt: '2026-10-23T08:00:00.000Z',
        invalidatedAt: '2026-10-24T00:00:00.000Z',
        status: 'confirmed' as const,
      },
    ];
    const makeDataset = (orderedDiagnoses: typeof diagnoses): ReportDataset => ({
      ...baseline,
      snapshot: { ...baseline.snapshot, asOf: '2026-10-24T15:00:00.000Z' },
      observations: [
        {
          id: 'obs-bn',
          divisionId: 'div-01',
          observedOn: '2026-10-16',
          capturedAt: '2026-10-16T06:30:00Z',
          suspectedDiseaseId: 'disease-01',
          status: 'in_review',
        },
      ],
      referrals: [
        {
          id: 'ref-bn',
          observationId: 'obs-bn',
          referredOn: '2026-10-17',
          caseId: 'case-bn',
          awaitingDiagnosis: false,
        },
      ],
      reviewHistory: [
        {
          observationId: 'obs-bn',
          sequence: 1,
          effectiveOn: '2026-10-17',
          status: 'in_review',
          correctionApprovalPending: false,
        },
      ],
      diagnoses: orderedDiagnoses,
    });
    const forward = (await new AnalyticsReportsService({
      readDashboard: (request) => fixture.readDashboard(request),
      readReports: async () => makeDataset(diagnoses),
    }).read('bottlenecks', { period: '30' }, fixtureScope)) as {
      queue: { rows: { diagnosis: { id: string } | null }[] };
    };
    const reversed = (await new AnalyticsReportsService({
      readDashboard: (request) => fixture.readDashboard(request),
      readReports: async () => makeDataset([...diagnoses].reverse()),
    }).read('bottlenecks', { period: '30' }, fixtureScope)) as {
      queue: { rows: { diagnosis: { id: string } | null }[] };
    };
    expect(forward.queue.rows[0].diagnosis?.id).toBe('diag-latest-a');
    expect(reversed.queue.rows[0].diagnosis?.id).toBe('diag-latest-a');
  });
});
