import { EffectiveDashboardRepository, PracticeDashboardEvidence } from '../infrastructure/effective-dashboard.repository.js';
import { FixtureAnalyticsRepository } from '../infrastructure/fixture-analytics.repository.js';
import { SyntheticDashboardAuthority } from '../infrastructure/synthetic-dashboard-authority.js';
import { AnalyticsReportsService } from './analytics-reports.service.js';
import type { ExactDashboardRepository } from './exact-dashboard.service.js';
import { ExactDiseaseReportService } from './exact-disease-report.service.js';

const one = 'Bearer phase2c-allow';
const both = 'Bearer phase2c-multiple';
const other = 'Bearer phase2c-other';
const authority = new SyntheticDashboardAuthority({ NODE_ENV: 'test', ANALYTICS_SYNTHETIC_EXACT_DASHBOARD: 'true' });
const fixtures = new FixtureAnalyticsRepository();
const effective = () => new EffectiveDashboardRepository(fixtures, new PracticeDashboardEvidence());
const create = (repo: ExactDashboardRepository = effective()) => new ExactDiseaseReportService(repo, authority);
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
  [{ granularity: 'day' }, one, 400], [{ sort: 'name', limit: '1' }, one, 400],
] as const)('rejects an unauthorized pair or unsupported filter %# before reading', async (query, token, status) => {
  const repo = effective();
  const read = vi.spyOn(repo, 'readReports');
  await expect(create(repo).read(query, token)).rejects.toMatchObject({ status });
  expect(read).not.toHaveBeenCalled();
});

it('excludes sibling locations and uses scoped suspected counts as the denominator', async () => {
  const reports = create();
  const [first, second, combined] = await Promise.all([reports.read({}, one), reports.read({}, other), reports.read({}, both)]);
  expect(combined.divisions.map(row => [row.estateId, row.id])).toEqual([['est-01', 'div-01'], ['est-02', 'div-03']]);
  const total = [...first.rows, ...second.rows].reduce((sum, row) => sum + row.suspected, 0);
  expect(total).toBeGreaterThan(0);
  expect(combined.rows.reduce((sum, row) => sum + row.suspected, 0)).toBe(total);
  for (const row of combined.rows) {
    const separate = [...first.rows, ...second.rows].filter(item => item.id === row.id);
    expect(row.suspected).toBe(separate.reduce((sum, item) => sum + item.suspected, 0));
    expect(row.confirmed).toBe(separate.reduce((sum, item) => sum + item.confirmed, 0));
    expect(row.percentage).toBeCloseTo(row.suspected * 100 / total);
  }
  expect(JSON.stringify(combined)).not.toMatch(/div-02|div-04/);
  expect(combined).not.toHaveProperty('trend');
  expect(combined).not.toHaveProperty('nextCursor');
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
  expect(result.estates).toEqual(expected.estates);
  expect(result.divisions).toEqual(expected.divisions);
  expect(JSON.stringify(result.rows)).not.toMatch(/hidden|never-observed/);
  await expect(reports.read({ query: 'Unauthorized Division' }, one)).resolves.toMatchObject({ rows: [], divisions: [] });
  for (const diseaseId of ['disease-hidden', 'unknown', 'never-observed']) {
    await expect(reports.read({ diseaseId }, one)).rejects.toMatchObject({
      status: 403, code: 'FORBIDDEN', message: 'The requested reporting scope is unavailable.',
    });
  }
});

it('keeps diagnosis counts on confirmation dates with genuine zero suspected share', async () => {
  const reports = create();
  const query = { estateId: 'est-02', divisionId: 'div-03' };
  const diagnosisDay = await reports.read({ ...query, ...day('2026-10-24') }, both);
  expect(diagnosisDay.rows).toEqual([expect.objectContaining({
    id: 'disease-02', suspected: 0, confirmed: 1, percentage: 0,
    confirmedByDivision: [{ divisionId: 'div-03', count: 1 }],
  })]);
  const capturedDay = await reports.read({ ...query, ...day('2026-10-17') }, both);
  expect(capturedDay.rows.some(row => row.suspected > 0)).toBe(true);
  expect(capturedDay.rows.every(row => row.confirmed === 0)).toBe(true);
  expect((await reports.read(day('2026-10-24'), one)).rows.every(row => row.confirmed === 0)).toBe(true);
  await expect(reports.read(day('2026-09-01'), one)).resolves.toMatchObject({ rows: [] });
});

it('reassigns one observation at its original date after application, excluding pending and duplicate events', async () => {
  const evidence = new PracticeDashboardEvidence();
  const original = evidence.original.bind(evidence);
  const pending = create(new EffectiveDashboardRepository(fixtures, {
    original, applications: start => evidence.applications(start).map(event => ({
      ...event, evidence: { ...event.evidence, appliedAt: '2026-10-25T14:00:00Z' },
    })),
  }));
  const duplicate = create(new EffectiveDashboardRepository(fixtures, {
    original, applications: start => evidence.applications(start).flatMap(event => [event, event]),
  }));
  const query = { ...day('2026-10-02'), estateId: 'est-01', divisionId: 'div-01' };
  const before = await create(fixtures).read(query, one);
  expect(before.rows).toEqual([expect.objectContaining({ id: 'disease-02', suspected: 1, confirmed: 0, percentage: 100 })]);
  expect((await pending.read(query, one)).rows).toEqual(before.rows);
  expect((await duplicate.read(query, one)).rows).toEqual([expect.objectContaining({
    id: 'disease-01', suspected: 1, confirmed: 0, percentage: 100, suspectedByDivision: [{ divisionId: 'div-01', count: 1 }],
  })]);
  const [oldMetrics, revisedMetrics] = await Promise.all([create(fixtures).read({}, both), duplicate.read({}, both)]);
  expect(revisedMetrics.rows.map(row => [row.id, row.confirmed])).toEqual(oldMetrics.rows.map(row => [row.id, row.confirmed]));
});

it('preserves distinct same-name identifiers and omits missing and unknown suspected references', async () => {
  const repo: ExactDashboardRepository = {
    exactPairCatalogue: workspace => fixtures.exactPairCatalogue(workspace),
    async readReports(request) {
      const data = await fixtures.readReports(request);
      return {
        ...data,
        catalog: data.catalog.map(disease => ({ ...disease, name: 'Shared label' })),
        observations: data.observations.map((row, index) => index === 0 ? { ...row, suspectedDiseaseId: null }
          : index === 1 ? { ...row, suspectedDiseaseId: 'unknown-reference' } : row),
      };
    },
  };
  const rows = (await create(repo).read({}, both)).rows;
  expect(rows.length).toBeGreaterThan(1);
  expect(rows.every(row => row.name === 'Shared label')).toBe(true);
  expect(new Set(rows.map(row => row.id)).size).toBe(rows.length);
  expect(rows.some(row => row.id === 'unknown-reference')).toBe(false);
});

it('preserves the independent catalogue response for an empty report', async () => {
  const independent = await new AnalyticsReportsService(fixtures).read('diseases', day('2026-09-01'), { kind: 'fixture-only' });
  expect(independent).toMatchObject({ rows: expect.arrayContaining([expect.objectContaining({ id: 'disease-01', suspected: 0, confirmed: 0 })]) });
});

it('pins the filtered view and rejects foreign workspaces, expired keys and incompatible filters', async () => {
  const reports = create();
  const initial = await reports.read({ query: '  DIV-0 ' }, both);
  const version = initial.meta.snapshotId;
  await expect(reports.read({ query: 'div-0', version }, both)).resolves.toEqual(initial);
  for (const query of [{ query: 'div-0', period: '7', version }, { query: 'div-0', version: 'practice-v1' }]) {
    await expect(reports.read(query, both)).rejects.toMatchObject({ status: 409 });
  }
  await expect(reports.read({ query: 'div-0', version }, other)).rejects.toMatchObject({ status: 409 });
  await expect(create().read({ query: 'div-0', version }, both)).rejects.toMatchObject({ status: 409 });
  const selected = initial.rows.find(row => row.suspected > 0)!;
  const filtered = await reports.read({ diseaseId: selected.id, query: 'div-0' }, both);
  expect(filtered.rows).toEqual([expect.objectContaining({ id: selected.id, suspected: selected.suspected, percentage: 100 })]);
});

it('rejects stale snapshots after actor, session or grant revision changes', async () => {
  const principal = await authority.evaluate(one, 'read') as Record<string, unknown>;
  let current = principal;
  const reports = new ExactDiseaseReportService(effective(), { evaluate: async () => current });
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
  await expect(new ExactDiseaseReportService(effective(), { evaluate }).read({}, one))
    .rejects.toMatchObject({ status: change === 'revoked' ? 401 : change === 'changed' ? 403 : 503 });
});
