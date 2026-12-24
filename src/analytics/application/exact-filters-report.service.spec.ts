import { EffectiveDashboardRepository, PracticeDashboardEvidence } from '../infrastructure/effective-dashboard.repository.js';
import { FixtureAnalyticsRepository } from '../infrastructure/fixture-analytics.repository.js';
import { SyntheticDashboardAuthority } from '../infrastructure/synthetic-dashboard-authority.js';
import { AnalyticsReportsService } from './analytics-reports.service.js';
import type { ExactDashboardRepository } from './exact-dashboard.service.js';
import { ExactBottlenecksReportService } from './exact-bottlenecks-report.service.js';
import { ExactFiltersReportService } from './exact-filters-report.service.js';

const one = 'Bearer phase2c-allow';
const both = 'Bearer phase2c-multiple';
const other = 'Bearer phase2c-other';
const authority = new SyntheticDashboardAuthority({ NODE_ENV: 'test', ANALYTICS_SYNTHETIC_EXACT_DASHBOARD: 'true' });
const fixtures = new FixtureAnalyticsRepository();
const effective = () => new EffectiveDashboardRepository(fixtures, new PracticeDashboardEvidence());
const create = (repo: ExactDashboardRepository = effective()) => new ExactFiltersReportService(repo, authority);
const day = (date: string) => ({ period: 'custom', from: date, to: date });

beforeEach(() => { vi.stubEnv('NODE_ENV', 'test'); });
afterEach(() => vi.unstubAllEnvs());

it.each([
  ['phase2c-denied', 403], ['phase2c-invalid', 401], ['phase2c-expired', 401],
  ['phase2c-revoked', 401], ['phase2c-unavailable', 503], ['phase2c-malformed', 503], ['phase2c-empty', 403],
] as const)('rejects scenario %s before reading', async (scenario, status) => {
  const repo = effective();
  const read = vi.spyOn(repo, 'readReports');
  await expect(create(repo).read({}, 'Bearer ' + scenario)).rejects.toMatchObject({ status });
  expect(read).not.toHaveBeenCalled();
});

it.each([
  [{ estateId: 'est-02' }, one, 403], [{ divisionId: 'div-02' }, one, 403],
  [{ estateId: 'est-01', divisionId: 'div-03' }, both, 403], [{ diseaseId: '' }, one, 400],
  [{ granularity: 'day' }, one, 400], [{ sort: 'name', limit: '1' }, one, 400], [{ statuses: 'overdue' }, one, 400],
  [{ pairs: 'est-01/div-02' }, one, 400], [{ report: 'diseases' }, one, 400],
  [{ estateId: ['est-01'] }, one, 400], [{ from: '2026-10-24' }, one, 400],
] as const)('rejects an unauthorized pair or unsupported filter %# before reading', async (query, token, status) => {
  const repo = effective();
  const read = vi.spyOn(repo, 'readReports');
  await expect(create(repo).read(query, token)).rejects.toMatchObject({ status });
  expect(read).not.toHaveBeenCalled();
});

it('denies omitted Division grants and Administrator without the report permission', async () => {
  const principal = await authority.evaluate(one, 'read') as Record<string, unknown>;
  const repo = effective();
  const read = vi.spyOn(repo, 'readReports');
  const omitted = { ...principal, pairs: [{ estateId: 'est-01' }] };
  const administrator = { ...principal, roles: ['Administrator'], permissions: [] };
  await expect(new ExactFiltersReportService(repo, { evaluate: async () => omitted }).read({}, one))
    .rejects.toMatchObject({ status: 503 });
  await expect(new ExactFiltersReportService(repo, { evaluate: async () => administrator }).read({}, one))
    .rejects.toMatchObject({ status: 403 });
  expect(read).not.toHaveBeenCalled();
});

it('rejects ambiguous parent resolution without loading report data', async () => {
  const repo = effective();
  const catalogue = repo.exactPairCatalogue('synthetic-workspace-one');
  vi.spyOn(repo, 'exactPairCatalogue').mockReturnValue({
    ...catalogue, divisions: [...catalogue.divisions, { id: 'div-01', estateId: 'est-02' }],
  });
  const read = vi.spyOn(repo, 'readReports');
  await expect(create(repo).read({}, one)).rejects.toMatchObject({ status: 503 });
  expect(read).not.toHaveBeenCalled();
});

it('excludes unauthorized suspected and confirmed sentinels and makes hidden and unknown filters indistinguishable', async () => {
  const unrestricted = await fixtures.readReports({ scope: { kind: 'fixture-only' } });
  const hidden = unrestricted.observations.find(row => row.id === 'obs-28')!;
  const referral = unrestricted.referrals.find(row => row.observationId === hidden.id)!;
  const confirmed = unrestricted.diagnoses.find(row => row.referralId === referral.id)!;
  const repo: ExactDashboardRepository = {
    exactPairCatalogue: workspace => fixtures.exactPairCatalogue(workspace),
    async readReports(request) {
      const data = await fixtures.readReports(request);
      return {
        ...data,
        divisions: [...data.divisions, { id: 'div-04', estateId: 'est-02', name: 'Unauthorized Division' }],
        observations: [...data.observations, { ...hidden, suspectedDiseaseId: 'disease-hidden' }],
        referrals: [...data.referrals, referral],
        diagnoses: [...data.diagnoses, { ...confirmed, diseaseId: 'disease-hidden' }],
        catalog: [...data.catalog, { id: 'disease-hidden', name: 'Unauthorized disease' }, { id: 'never-observed', name: 'Unused category' }],
      };
    },
  };
  const reports = create(repo);
  const expected = await create(fixtures).read({}, one);
  const result = await reports.read({}, one);
  expect(result.rows).toEqual(expected.rows);
  expect(result.options.estates).toEqual(expected.options.estates);
  expect(result.options.divisions).toEqual(expected.options.divisions);
  expect(JSON.stringify(result)).not.toMatch(/hidden|never-observed/);
  await expect(reports.read({ query: 'Unauthorized Division' }, one)).resolves.toMatchObject({ rows: [], options: { diseases: [] } });
  for (const diseaseId of ['disease-hidden', 'unknown', 'never-observed']) {
    await expect(reports.read({ diseaseId }, one)).rejects.toMatchObject({
      status: 403, code: 'FORBIDDEN', message: 'The requested reporting scope is unavailable.',
    });
  }
});

it('rejects stale snapshots after actor, session or grant revision changes', async () => {
  const principal = await authority.evaluate(one, 'read') as Record<string, unknown>;
  let current = principal;
  const reports = new ExactFiltersReportService(effective(), { evaluate: async () => current });
  const initial = await reports.read({}, one);
  for (const change of [{ actorId: 'another' }, { sessionId: 'another' }, { revision: 'another' }]) {
    current = { ...principal, ...change };
    await expect(reports.read({ version: initial.meta.snapshotId }, one)).rejects.toMatchObject({ status: 409 });
  }
});

it.each(['revoked', 'changed', 'unavailable'] as const)('does not release data when authorization is %s during the read', async change => {
  const principal = await authority.evaluate(one, 'read') as Record<string, unknown>;
  const evaluate = async (_credential: string | undefined, stage: 'read' | 'release') => {
    if (stage === 'read') return principal;
    if (change === 'unavailable') throw new Error('private diagnostic');
    if (change === 'revoked') return { ...principal, revoked: true };
    return { ...principal, pairs: [{ estateId: 'est-02', divisionId: 'div-03' }] };
  };
  await expect(new ExactFiltersReportService(effective(), { evaluate }).read({}, one))
    .rejects.toMatchObject({ status: change === 'revoked' ? 401 : change === 'changed' ? 403 : 503 });
});

it('returns only current exact pairs and keeps authorized locations for an empty period', async () => {
  const reports = create();
  const [first, second, combined] = await Promise.all([
    reports.read({}, one), reports.read({}, other), reports.read(day('2026-09-01'), both),
  ]);
  expect(first.options.divisions.map(({ id }) => id)).toEqual(['div-01']);
  expect(second.options.divisions.map(({ id }) => id)).toEqual(['div-03']);
  expect(combined.options.estates.map(({ id }) => id).sort((a, b) => a.localeCompare(b))).toEqual(['est-01', 'est-02']);
  expect(combined.options.divisions.map(({ estateId, id }) => [estateId, id]).sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))).toEqual([
    ['est-01', 'div-01'], ['est-02', 'div-03'],
  ]);
  expect(combined.options.diseases).toEqual([]);
  expect(combined.rows.every(row => row.totalObservations === 0)).toBe(true);
  expect(JSON.stringify(combined)).not.toMatch(/div-02|div-04|caseId|actorId|sessionId|estateIds/);
});

it('preserves equal labels and orders by identity when labels tie', async () => {
  const repo = effective();
  const read = repo.readReports.bind(repo);
  vi.spyOn(repo, 'readReports').mockImplementation(async request => {
    const data = await read(request);
    return {
      ...data,
      estates: data.estates.map(item => ({ ...item, name: 'Equal Estate' })).reverse(),
      divisions: data.divisions.map(item => ({ ...item, name: 'Equal Division' })).reverse(),
      catalog: data.catalog.map(item => ({ ...item, name: 'Equal disease' })).reverse(),
    };
  });
  const { options } = await create(repo).read({}, both);
  expect(options.estates.map(item => item.id)).toEqual(['est-01', 'est-02']);
  expect(options.divisions.map(item => item.id)).toEqual(['div-01', 'div-03']);
  const diseases = options.diseases.map(item => item.id);
  expect(diseases.length).toBeGreaterThan(1);
  expect(diseases).toEqual([...new Set(diseases)].sort());
});

it('preserves supported preview controls and checks disease membership with the selected location and dates', async () => {
  const reports = create();
  const query = { ...day('2026-10-24'), estateId: 'est-02', divisionId: 'div-03', query: 'DIV-03',
    statuses: '', measure: 'confirmed', diseaseId: 'disease-02' };
  const result = await reports.read(query, both);
  expect(result.applied).toMatchObject({ statuses: [], measure: 'confirmed', query: 'DIV-03' });
  expect(result.options.diseases).toContainEqual(expect.objectContaining({ id: 'disease-02' }));
  expect(result.rows).toMatchObject([{ id: 'div-03', totalObservations: 0, confirmedDiagnoses: 1 }]);
  await expect(reports.read({ ...query, ...day('2026-09-01') }, both)).rejects.toMatchObject({ status: 403 });
});

it('keeps confirmed-only Filters options from granting eligibility in the Bottlenecks report', async () => {
  const repo = effective();
  const query = { ...day('2026-10-24'), estateId: 'est-02', divisionId: 'div-03', diseaseId: 'disease-02' };
  expect((await create(repo).read(query, both)).options.diseases).toContainEqual(expect.objectContaining({ id: 'disease-02' }));
  await expect(new ExactBottlenecksReportService(repo, authority).read(query, both))
    .rejects.toMatchObject({ status: 403 });
});

it('uses applied Capture evidence while preserving Cases attribution and suppressing duplicate observations', async () => {
  const evidence = new PracticeDashboardEvidence();
  const original = evidence.original.bind(evidence);
  const awaiting = create(new EffectiveDashboardRepository(fixtures, {
    original, applications: () => [],
  }));
  const after = create(new EffectiveDashboardRepository(fixtures, {
    original, applications: start => evidence.applications(start).flatMap(event => [event, event]),
  }));
  const query = { ...day('2026-10-02'), estateId: 'est-01', divisionId: 'div-01' };
  const [before, applied] = await Promise.all([awaiting.read(query, one), after.read(query, one)]);
  expect(before.options.diseases.map(item => item.id)).toEqual(['disease-02']);
  expect(applied.options.diseases.map(item => item.id)).toEqual(['disease-01']);
  expect(applied.rows.map(row => row.totalObservations)).toEqual([1]);
  const confirmedDay = { ...day('2026-10-24'), estateId: 'est-02', divisionId: 'div-03' };
  expect((await after.read(confirmedDay, both)).rows.map(row => row.confirmedDiagnoses))
    .toEqual((await awaiting.read(confirmedDay, both)).rows.map(row => row.confirmedDiagnoses));
});

it('rejects incompatible selections and foreign workspace snapshots without historical reconstruction', async () => {
  const service = create();
  const { meta: { snapshotId: version } } = await service.read({ query: ' DIV-0 ' }, both);
  await expect(service.read({ query: 'div-0', version }, both)).resolves.toMatchObject({ meta: { snapshotId: version } });
  await expect(service.read({ query: 'div-0', version }, other)).rejects.toMatchObject({ status: 409 });
  await expect(service.read({ query: 'div-0', statuses: '', version }, both)).rejects.toMatchObject({ status: 409 });
  await expect(service.read({ version: 'practice-v1' }, both)).rejects.toMatchObject({ status: 409 });
});

it('keeps independent Filters catalogue and empty report semantics', async () => {
  const report = await new AnalyticsReportsService(fixtures).read('filters', day('2026-09-01'), { kind: 'fixture-only' });
  expect(report).toMatchObject({
    options: {
      divisions: expect.arrayContaining([expect.objectContaining({ id: 'div-02' })]),
      diseases: expect.arrayContaining([expect.objectContaining({ id: 'disease-01' })]),
    },
  });
});
