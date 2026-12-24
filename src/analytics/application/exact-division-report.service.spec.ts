import { EffectiveDashboardRepository, PracticeDashboardEvidence } from '../infrastructure/effective-dashboard.repository.js';
import { FixtureAnalyticsRepository } from '../infrastructure/fixture-analytics.repository.js';
import { SyntheticDashboardAuthority } from '../infrastructure/synthetic-dashboard-authority.js';
import type { ExactDashboardRepository } from './exact-dashboard.service.js';
import { ExactDivisionReportService } from './exact-division-report.service.js';
import { AnalyticsReportsService } from './analytics-reports.service.js';

const one = 'Bearer phase2c-allow';
const both = 'Bearer phase2c-multiple';
const other = 'Bearer phase2c-other';
const authority = new SyntheticDashboardAuthority({ NODE_ENV: 'test', ANALYTICS_SYNTHETIC_EXACT_DASHBOARD: 'true' });
const fixtures = new FixtureAnalyticsRepository();
const effective = () => new EffectiveDashboardRepository(fixtures, new PracticeDashboardEvidence());
const service = (repo: ExactDashboardRepository = effective()) => new ExactDivisionReportService(repo, authority);

beforeEach(() => { vi.stubEnv('NODE_ENV', 'test'); });
afterEach(() => vi.unstubAllEnvs());

it.each([
  ['phase2c-denied', 403], ['phase2c-export-only', 403], ['phase2c-invalid', 401], ['phase2c-expired', 401],
  ['phase2c-revoked', 401], ['phase2c-unavailable', 503], ['phase2c-malformed', 503], ['phase2c-empty', 403],
] as const)('rejects authority scenario %s before reading', async (scenario, status) => {
  const repo = effective();
  const read = vi.spyOn(repo, 'readReports');
  await expect(service(repo).read({}, 'Bearer ' + scenario)).rejects.toMatchObject({ status });
  expect(read).not.toHaveBeenCalled();
});

it.each([
  [{ estateId: 'est-02' }, one, 403], [{ divisionId: 'div-02' }, one, 403],
  [{ estateId: 'est-01', divisionId: 'div-03' }, both, 403], [{ divisionId: 'Div-01' }, both, 403],
  [{ estateId: '' }, one, 400], [{ sort: 'verified' }, one, 400], [{ granularity: 'day' }, one, 400],
  [{ limit: '1', cursor: 'next' }, one, 400], [{ period: 'custom', from: '2026-10-03', to: '2026-10-01' }, one, 400],
] as const)('rejects unsupported or unauthorized filters %# before reading', async (query, credential, status) => {
  const repo = effective();
  const read = vi.spyOn(repo, 'readReports');
  await expect(service(repo).read(query, credential)).rejects.toMatchObject({ status });
  expect(read).not.toHaveBeenCalled();
});

it.each(['unknown', 'ambiguous', 'omitted', 'role only'] as const)('rejects %s scope without expansion', async scenario => {
  const repo = effective();
  if (scenario === 'ambiguous') {
    const catalogue = repo.exactPairCatalogue('synthetic-workspace-one');
    vi.spyOn(repo, 'exactPairCatalogue').mockReturnValue({
      ...catalogue, divisions: [...catalogue.divisions, { id: 'div-01', estateId: 'est-02' }],
    });
  }
  const trusted = await authority.evaluate(one, 'read') as Record<string, unknown>;
  const evaluate = async () => scenario === 'ambiguous' ? trusted
    : scenario === 'role only' ? { ...trusted, permissions: [], role: 'Administrator' }
    : { ...trusted, pairs: [{ estateId: 'est-01', divisionId: scenario === 'unknown' ? 'div-missing' : undefined }] };
  const read = vi.spyOn(repo, 'readReports');
  await expect(new ExactDivisionReportService(repo, { evaluate }).read({}, one))
    .rejects.toMatchObject({ status: scenario === 'role only' ? 403 : 503 });
  expect(read).not.toHaveBeenCalled();
});

it('returns only exact pairs and preserves review metrics for simultaneous workspaces', async () => {
  const reports = service();
  const [first, second, combined] = await Promise.all([
    reports.read({}, one), reports.read({}, other), reports.read({}, both),
  ]);
  expect(first.rows).toHaveLength(1);
  expect(second.rows).toHaveLength(1);
  expect(combined.rows).toHaveLength(2);
  expect(combined.rows).toEqual(expect.arrayContaining([...first.rows, ...second.rows]));
  expect(combined.rows.map(row => [row.estateId, row.id]).sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))).toEqual([['est-01', 'div-01'], ['est-02', 'div-03']]);
  expect(combined.rows[0]).toHaveProperty('countsByStatus');
  expect(combined.rows[0]).not.toHaveProperty('confirmedDiagnoses');
  expect(combined).not.toHaveProperty('totals');
  expect(JSON.stringify(combined)).not.toMatch(/div-02|div-04|River Bend|Lower Ridge/);
  const independent = await new AnalyticsReportsService(fixtures).read('divisions', {}, { kind: 'fixture-only' });
  expect(independent).toMatchObject({
    rows: expect.arrayContaining([expect.objectContaining({ id: 'div-02' }), expect.objectContaining({ id: 'div-04' })]),
  });
});

it('keeps equal names distinct and excludes unauthorized observation, disease and search sentinels', async () => {
  const broad = await fixtures.readReports({ scope: { kind: 'fixture-only' } });
  const hidden = broad.observations.find(row => row.divisionId === 'div-02')!;
  const repo: ExactDashboardRepository = {
    exactPairCatalogue: workspace => fixtures.exactPairCatalogue(workspace),
    async readReports(request) {
      const data = await fixtures.readReports(request);
      return {
        ...data,
        divisions: [...data.divisions.map(row => ({ ...row, name: 'Same Division' })),
          { id: 'div-02', estateId: 'est-01', name: 'Unauthorized location sentinel' }],
        observations: [...data.observations, { ...hidden, suspectedDiseaseId: 'disease-sentinel' }],
        catalog: [...data.catalog, { id: 'disease-sentinel', name: 'Unauthorized disease sentinel' }],
        reviewHistory: [...data.reviewHistory, ...broad.reviewHistory.filter(row => row.observationId === hidden.id)],
      };
    },
  };
  const reports = service(repo);
  const result = await reports.read({ sort: 'name' }, both);
  const expected = await service(fixtures).read({}, both);
  expect(result.rows.map(row => [row.estateId, row.id, row.name])).toEqual([
    ['est-01', 'div-01', 'Same Division'], ['est-02', 'div-03', 'Same Division'],
  ]);
  for (const row of result.rows) {
    expect(row).toEqual({ ...expected.rows.find(item => item.id === row.id), name: 'Same Division' });
  }
  expect(JSON.stringify(result)).not.toMatch(/sentinel|div-02/);
  await expect(reports.read({ query: 'Unauthorized location' }, both)).resolves.toMatchObject({ rows: [], estates: [] });
});

it('keeps pending Capture changes out and reports one applied revision at the original date and Division', async () => {
  const evidence = new PracticeDashboardEvidence();
  const original = evidence.original.bind(evidence);
  const pending = service(new EffectiveDashboardRepository(fixtures, {
    original,
    applications: start => evidence.applications(start).map(event => ({
      ...event, evidence: { ...event.evidence, appliedAt: '2026-10-25T14:00:00Z' },
    })),
  }));
  const duplicate = service(new EffectiveDashboardRepository(fixtures, {
    original, applications: start => evidence.applications(start).flatMap(event => [event, event]),
  }));
  const query = { estateId: 'est-01', divisionId: 'div-01', period: 'custom', from: '2026-10-02', to: '2026-10-02' };
  const baseline = (await service(fixtures).read(query, one)).rows[0];
  const corrected = (await duplicate.read(query, one)).rows[0];
  expect(baseline).toMatchObject({ id: 'div-01', estateId: 'est-01', totalObservations: 1 });
  expect((await pending.read(query, one)).rows[0].topSuspectedDisease).toEqual(baseline.topSuspectedDisease);
  expect(corrected).toEqual({ ...baseline, topSuspectedDisease: expect.objectContaining({ id: 'disease-01', count: 1 }) });
  expect(corrected.topSuspectedDisease).not.toEqual(baseline.topSuspectedDisease);
  const empty = await duplicate.read({ ...query, from: '2026-09-01', to: '2026-09-01' }, one);
  expect(empty.rows[0]).toMatchObject({ id: 'div-01', totalObservations: 0, topSuspectedDisease: null });
});

it('binds the snapshot to normalized filters and rejects restart, foreign reports and foreign workspaces', async () => {
  const reports = service();
  const filters = { estateId: 'est-01', divisionId: 'div-01', diseaseId: 'disease-01', period: '7', direction: 'desc' };
  const first = await reports.read(filters, both);
  const version = first.meta.snapshotId;
  await expect(reports.read({ ...filters, sort: 'name', version }, both)).resolves.toEqual(first);
  for (const query of [
    { ...filters, period: '30', version }, { ...filters, direction: 'asc', version },
    { ...filters, version: 'practice-v1' }, { ...filters, version: 'estate-other' },
  ]) await expect(reports.read(query, both)).rejects.toMatchObject({ status: 409 });
  const foreign = await reports.read({}, other);
  await expect(reports.read({ version: foreign.meta.snapshotId }, both)).rejects.toMatchObject({ status: 409 });
  await expect(service().read({ ...filters, version }, both)).rejects.toMatchObject({ status: 409 });
});

it('rejects snapshot reuse by a different actor, session or authorization revision with the same pairs', async () => {
  const trusted = await authority.evaluate(one, 'read') as Record<string, unknown>;
  let current = trusted;
  const reports = new ExactDivisionReportService(effective(), { evaluate: async () => current });
  const initial = await reports.read({}, one);
  for (const change of [{ actorId: 'another-actor' }, { sessionId: 'another-session' }, { revision: 'updated' }]) {
    current = { ...trusted, ...change };
    await expect(reports.read({ version: initial.meta.snapshotId }, one)).rejects.toMatchObject({ status: 409 });
  }
});

it.each(['revoked', 'new scope', 'unavailable'] as const)('does not release rows after authority becomes %s', async change => {
  const repo = effective();
  const read = repo.readReports.bind(repo);
  let readComplete = false;
  vi.spyOn(repo, 'readReports').mockImplementation(async request => {
    const data = await read(request);
    readComplete = true;
    return data;
  });
  const principal = await authority.evaluate(one, 'read') as Record<string, unknown>;
  const evaluate = async () => {
    if (!readComplete) return principal;
    if (change === 'unavailable') throw new Error('private provider details');
    if (change === 'revoked') return { ...principal, revoked: true };
    return { ...principal, pairs: [{ estateId: 'est-02', divisionId: 'div-03' }] };
  };
  await expect(new ExactDivisionReportService(repo, { evaluate }).read({}, one)).rejects.toMatchObject({
    status: change === 'revoked' ? 401 : change === 'new scope' ? 403 : 503,
  });
});
