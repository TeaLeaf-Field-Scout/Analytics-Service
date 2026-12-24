import { EffectiveDashboardRepository, PracticeDashboardEvidence } from '../infrastructure/effective-dashboard.repository.js';
import { FixtureAnalyticsRepository } from '../infrastructure/fixture-analytics.repository.js';
import { SyntheticDashboardAuthority } from '../infrastructure/synthetic-dashboard-authority.js';
import type { ExactDashboardRepository } from './exact-dashboard.service.js';
import { ExactEstateReportService } from './exact-estate-report.service.js';
import { AnalyticsReportsService } from './analytics-reports.service.js';

const one = 'Bearer phase2c-allow';
const multiple = 'Bearer phase2c-multiple';
const other = 'Bearer phase2c-other';
const authority = new SyntheticDashboardAuthority({ NODE_ENV: 'test', ANALYTICS_SYNTHETIC_EXACT_DASHBOARD: 'true' });
const makeRepo = () => new EffectiveDashboardRepository(new FixtureAnalyticsRepository(), new PracticeDashboardEvidence());

beforeEach(() => { vi.stubEnv('NODE_ENV', 'test'); });
afterEach(() => vi.unstubAllEnvs());

it.each([
  ['phase2c-denied', 403], ['phase2c-export-only', 403], ['phase2c-disabled', 403],
  ['phase2c-invalid', 401], ['phase2c-expired', 401], ['phase2c-revoked', 401],
  ['phase2c-unavailable', 503], ['phase2c-malformed', 503], ['phase2c-empty', 403],
] as const)('fails before reading with synthetic scenario %s', async (name, status) => {
  const repository = makeRepo();
  const read = vi.spyOn(repository, 'readReports');
  await expect(new ExactEstateReportService(repository, authority).read({}, 'Bearer ' + name)).rejects.toMatchObject({ status });
  expect(read).not.toHaveBeenCalled();
});

it.each(['ambiguous Division', 'omitted Division', 'role only'] as const)('rejects %s', async scenario => {
  const repository = makeRepo();
  const principal = await authority.evaluate(one, 'read') as Record<string, unknown>;
  if (scenario === 'ambiguous Division') {
    const actual = repository.exactPairCatalogue('synthetic-workspace-one');
    vi.spyOn(repository, 'exactPairCatalogue').mockReturnValue({
      ...actual, divisions: [...actual.divisions, { id: 'div-01', estateId: 'est-02' }],
    });
  }
  const evaluate = vi.fn(async () => scenario === 'role only' ? { ...principal, permissions: [], role: 'Administrator' }
    : scenario === 'omitted Division' ? { ...principal, pairs: [{ estateId: 'est-01' }] } : principal);
  const read = vi.spyOn(repository, 'readReports');
  await expect(new ExactEstateReportService(repository, { evaluate }).read({}, one))
    .rejects.toMatchObject({ status: scenario === 'role only' ? 403 : 503 });
  expect(read).not.toHaveBeenCalled();
});

it.each([
  [{ estateId: 'est-02' }, one, 403], [{ divisionId: 'div-02' }, one, 403],
  [{ estateId: 'est-01', divisionId: 'div-03' }, multiple, 403], [{ estateId: '' }, one, 400],
  [{ period: 'custom', from: '2026-10-03', to: '2026-10-01' }, one, 400],
  [{ limit: '1', cursor: 'unapproved' }, one, 400],
] as const)('rejects out-of-scope or unsupported queries before repository access', async (query, credential, status) => {
  const repository = makeRepo();
  const read = vi.spyOn(repository, 'readReports');
  await expect(new ExactEstateReportService(repository, authority).read(query, credential)).rejects.toMatchObject({ status });
  expect(read).not.toHaveBeenCalled();
});

it('aggregates only the authorized portions of both Estates and preserves practice metric definitions', async () => {
  const service = new ExactEstateReportService(makeRepo(), authority);
  const [single, second, combined] = await Promise.all([service.read({}, one), service.read({}, other), service.read({}, multiple)]);
  expect(new Set(combined.rows.map(row => row.id))).toEqual(new Set(['est-01', 'est-02']));
  expect(combined.rows).toEqual(expect.arrayContaining([...single.rows, ...second.rows]));
  for (const metric of ['totalObservations', 'verified', 'awaitingReview', 'flagged', 'confirmedDiagnoses'] as const) {
    expect(combined.totals[metric]).toBe(single.totals[metric] + second.totals[metric]);
  }
  const independent = await new AnalyticsReportsService(new FixtureAnalyticsRepository()).read('estates', {}, { kind: 'fixture-only' });
  if (!('totals' in independent)) throw new Error('Expected an independent Estate report');
  expect(independent.totals.totalObservations).toBeGreaterThan(combined.totals.totalObservations);
  expect(JSON.stringify(combined)).not.toMatch(/div-02|div-04|River Bend|Lower Ridge/);
  expect(Object.keys(combined).sort()).toEqual(['meta', 'rows', 'totals']);
  const excluded = await service.read({ query: 'River Bend' }, multiple);
  expect(excluded.rows).toEqual([]);
  expect(excluded.totals.totalObservations).toBe(0);
  const empty = await service.read({ period: 'custom', from: '2026-09-01', to: '2026-09-01' }, one);
  expect(empty.rows).toEqual([expect.objectContaining({ id: 'est-01', totalObservations: 0, confirmedDiagnoses: 0 })]);
});

it('excludes unauthorized observation, disease and location sentinels even in an over-returning dataset', async () => {
  const fixtures = new FixtureAnalyticsRepository();
  const unrestricted = await fixtures.readReports({ scope: { kind: 'fixture-only' } });
  const outside = unrestricted.observations.find(row => row.divisionId === 'div-02')!;
  const division = unrestricted.divisions.find(row => row.id === outside.divisionId)!;
  const repository: ExactDashboardRepository = {
    exactPairCatalogue: workspace => fixtures.exactPairCatalogue(workspace),
    async readReports(request) {
      const data = await fixtures.readReports(request);
      return {
        ...data,
        divisions: [...data.divisions, { ...division, name: 'Unauthorized location sentinel' }],
        observations: [...data.observations, { ...outside, suspectedDiseaseId: 'disease-sentinel' }],
        catalog: [...data.catalog, { id: 'disease-sentinel', name: 'Unauthorized disease sentinel' }],
        reviewHistory: [...data.reviewHistory, ...unrestricted.reviewHistory.filter(row => row.observationId === outside.id)],
      };
    },
  };
  const actual = await new ExactEstateReportService(repository, authority).read({}, one);
  const expected = await new ExactEstateReportService(fixtures, authority).read({}, one);
  expect(actual.totals).toEqual(expected.totals);
  expect(actual.rows).toEqual(expected.rows);
  expect(JSON.stringify(actual)).not.toMatch(/sentinel|div-02/);
});

it('sorts and filters within a snapshot and rejects versions across workspaces or report types', async () => {
  const service = new ExactEstateReportService(makeRepo(), authority);
  const [original, foreign] = await Promise.all([service.read({}, multiple), service.read({}, other)]);
  const version = original.meta.snapshotId;
  expect(foreign.meta.snapshotId).not.toBe(version);
  const filtered = await service.read({ version, estateId: 'est-02', divisionId: 'div-03', period: '7' }, multiple);
  expect(filtered.meta.snapshotId).toBe(version);
  expect(filtered.rows.map(row => row.id)).toEqual(['est-02']);
  const ascending = await service.read({ version, sort: 'name', direction: 'asc' }, multiple);
  const descending = await service.read({ version, sort: 'name', direction: 'desc' }, multiple);
  expect(ascending.rows).toEqual([...descending.rows].reverse());
  for (const invalid of [foreign.meta.snapshotId, 'practice-v1', 'expired']) {
    await expect(service.read({ version: invalid }, multiple)).rejects.toMatchObject({ status: 409 });
  }
  await expect(service.read({ version }, other)).rejects.toMatchObject({ status: 409 });
});

it('keeps one effective observation at the original capture date and Division through pending, applied and duplicate evidence', async () => {
  const evidence = new PracticeDashboardEvidence();
  const fixtures = new FixtureAnalyticsRepository();
  const pending: ExactDashboardRepository = {
    exactPairCatalogue: workspace => fixtures.exactPairCatalogue(workspace),
    async readReports(request) {
      const report = await fixtures.readReports(request);
      return {
        ...report,
        reviewHistory: report.reviewHistory.map(row => row.observationId === 'obs-01'
          ? { ...row, correctionApprovalPending: true } : row),
      };
    },
  };
  const original = new ExactEstateReportService(fixtures, authority);
  const unapplied = new ExactEstateReportService(new EffectiveDashboardRepository(pending, {
    original: evidence.original.bind(evidence),
    applications: start => evidence.applications(start).map(event => ({
      ...event, evidence: { ...event.evidence, appliedAt: '2026-10-25T14:00:00Z' },
    })),
  }), authority);
  const applied = new ExactEstateReportService(new EffectiveDashboardRepository(fixtures, {
    original: evidence.original.bind(evidence),
    applications: start => evidence.applications(start).flatMap(event => [event, event]),
  }), authority);
  const approvalOnly = new ExactEstateReportService(new EffectiveDashboardRepository(pending, {
    original: evidence.original.bind(evidence), applications: () => [],
  }), authority);
  const query = { estateId: 'est-01', divisionId: 'div-01', period: 'custom', from: '2026-10-02', to: '2026-10-02' };
  const [before, waiting, after, approved] = await Promise.all([
    original.read(query, one), unapplied.read(query, one), applied.read(query, one), approvalOnly.read(query, one),
  ]);
  expect(before.totals.totalObservations).toBe(1);
  expect(after.totals).toEqual(before.totals);
  expect(waiting.rows[0].suspectedByDisease).toEqual(before.rows[0].suspectedByDisease);
  expect(approved.rows[0].suspectedByDisease).toEqual(before.rows[0].suspectedByDisease);
  expect(after.rows[0].suspectedByDisease).toContainEqual(expect.objectContaining({ id: 'disease-01', count: 1 }));
  expect(before.rows[0].suspectedByDisease).not.toEqual(after.rows[0].suspectedByDisease);
});

it.each([['phase2c-changed', 403], ['phase2c-release-unavailable', 503]] as const)(
  'denies the result on the final check for %s', async (scenario, status) => {
    const service = new ExactEstateReportService(makeRepo(), authority);
    await expect(service.read({}, 'Bearer ' + scenario)).rejects.toMatchObject({ status });
  },
);

it('denies a changed exact-pair grant before response release', async () => {
  const initial = await authority.evaluate(one, 'read') as Record<string, unknown>;
  const evaluate = async (_credential: string | undefined, stage: 'read' | 'release') => stage === 'read'
    ? initial : { ...initial, pairs: [{ estateId: 'est-02', divisionId: 'div-03' }] };
  await expect(new ExactEstateReportService(makeRepo(), { evaluate }).read({}, one)).rejects.toMatchObject({ status: 403 });
});

it('denies a session revoked during repository reading', async () => {
  const repository = makeRepo();
  const original = repository.readReports.bind(repository);
  let revoked = false;
  vi.spyOn(repository, 'readReports').mockImplementation(async input => {
    const result = await original(input);
    revoked = true;
    return result;
  });
  const evaluate = (credential: string | undefined, stage: 'read' | 'release') =>
    authority.evaluate(revoked ? 'Bearer phase2c-revoked' : credential, stage);
  await expect(new ExactEstateReportService(repository, { evaluate }).read({}, one)).rejects.toMatchObject({ status: 401 });
});
