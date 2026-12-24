import { EffectiveDashboardRepository, PracticeDashboardEvidence } from '../infrastructure/effective-dashboard.repository.js';
import { FixtureAnalyticsRepository } from '../infrastructure/fixture-analytics.repository.js';
import { SyntheticDashboardAuthority } from '../infrastructure/synthetic-dashboard-authority.js';
import { AnalyticsReportsService } from './analytics-reports.service.js';
import type { ExactDashboardRepository } from './exact-dashboard.service.js';
import { ExactComparisonReportService } from './exact-comparison-report.service.js';

const one = 'Bearer phase2c-allow';
const both = 'Bearer phase2c-multiple';
const other = 'Bearer phase2c-other';
const authority = new SyntheticDashboardAuthority({ NODE_ENV: 'test', ANALYTICS_SYNTHETIC_EXACT_DASHBOARD: 'true' });
const fixtures = new FixtureAnalyticsRepository();
const effective = () => new EffectiveDashboardRepository(fixtures, new PracticeDashboardEvidence());
const create = (repo: ExactDashboardRepository = effective()) => new ExactComparisonReportService(repo, authority);
const day = (date: string) => ({ period: 'custom', from: date, to: date, granularity: 'day' });

beforeEach(() => { vi.stubEnv('NODE_ENV', 'test'); });
afterEach(() => vi.unstubAllEnvs());

it.each([
  ['phase2c-denied', 403], ['phase2c-invalid', 401], ['phase2c-expired', 401], ['phase2c-revoked', 401],
  ['phase2c-unavailable', 503], ['phase2c-malformed', 503], ['phase2c-empty', 403],
] as const)('rejects synthetic scenario %s before repository access', async (scenario, status) => {
  const repo = effective();
  const read = vi.spyOn(repo, 'readReports');
  await expect(create(repo).read({}, 'Bearer ' + scenario)).rejects.toMatchObject({ status });
  expect(read).not.toHaveBeenCalled();
});

it.each([
  [{ estateId: 'est-02' }, one, 403], [{ divisionId: 'div-02' }, one, 403],
  [{ estateId: 'est-01', divisionId: 'div-03' }, both, 403], [{ sort: 'name' }, one, 400],
  [{ limit: '0' }, one, 400], [{ granularity: 'quarter' }, one, 400],
] as const)('rejects an unauthorized pair or invalid query %#', async (query, token, status) => {
  const repo = effective();
  const read = vi.spyOn(repo, 'readReports');
  await expect(create(repo).read(query, token)).rejects.toMatchObject({ status });
  expect(read).not.toHaveBeenCalled();
});

it('fails closed when the observation Division cannot identify an unambiguous parent', async () => {
  const repo = effective();
  const current = repo.exactPairCatalogue('synthetic-workspace-one');
  const read = vi.spyOn(repo, 'readReports');
  vi.spyOn(repo, 'exactPairCatalogue').mockReturnValue({
    ...current, divisions: [...current.divisions, { id: 'div-01', estateId: 'est-02' }],
  });
  await expect(create(repo).read({}, one)).rejects.toMatchObject({ status: 503 });
  expect(read).not.toHaveBeenCalled();
});

it('keeps Capture and Cases in independent date windows and permits a confirmed-only category', async () => {
  const reports = create();
  const scope = { estateId: 'est-02', divisionId: 'div-03' };
  const captured = await reports.read({ ...scope, ...day('2026-10-17') }, both);
  expect(captured.trend.buckets[0]).toMatchObject({ suspected: 1, confirmed: 0 });
  expect(captured.confirmedDiagnoses).toBe(0);
  const confirmed = await reports.read({ ...scope, ...day('2026-10-24'), diseaseId: 'disease-02' }, both);
  expect(confirmed.trend.buckets[0]).toMatchObject({ suspected: 0, confirmed: 1 });
  expect(confirmed.byDisease).toEqual([expect.objectContaining({ id: 'disease-02', suspected: 0, confirmed: 1 })]);
  expect(confirmed.diagnoses.rows).toEqual([expect.objectContaining({ id: 'diag-02', observationId: 'obs-31', caseId: 'case-41' })]);
  expect(confirmed).not.toHaveProperty('accuracy');
  expect(confirmed).not.toHaveProperty('totalObservations');
  const empty = await reports.read(day('2026-09-01'), one);
  expect(empty.byDisease).toEqual([]);
  expect(empty.trend.buckets[0]).toMatchObject({ suspected: 0, confirmed: 0, awaiting: 0 });
});

it('excludes unauthorized records from both populations and hides catalogue-only IDs', async () => {
  const broad = await fixtures.readReports({ scope: { kind: 'fixture-only' } });
  const hidden = broad.observations.find(row => row.id === 'obs-28')!;
  const referral = broad.referrals.find(row => row.observationId === hidden.id)!;
  const diagnosis = broad.diagnoses.find(row => row.referralId === referral.id)!;
  const repo: ExactDashboardRepository = {
    exactPairCatalogue: workspace => fixtures.exactPairCatalogue(workspace),
    async readReports(request) {
      const valid = await fixtures.readReports(request);
      return {
        ...valid,
        divisions: [...valid.divisions, { id: 'div-04', estateId: 'est-02', name: 'Private location sentinel' }],
        observations: [...valid.observations, { ...hidden, suspectedDiseaseId: 'hidden-disease' }],
        referrals: [...valid.referrals, referral],
        diagnoses: [...valid.diagnoses, { ...diagnosis, diseaseId: 'hidden-disease' }],
        catalog: [...valid.catalog, { id: 'hidden-disease', name: 'Hidden disease' }, { id: 'unused', name: 'Unused label' }],
      };
    },
  };
  const service = create(repo);
  const baseline = await create(fixtures).read({}, both);
  const result = await service.read({}, both);
  expect(result.byDisease).toEqual(baseline.byDisease);
  expect(result.trend).toEqual(baseline.trend);
  expect(result.diagnoses).toEqual(baseline.diagnoses);
  expect(result.confirmedDiagnoses).toBe(baseline.confirmedDiagnoses);
  await expect(service.read({ query: 'Private location sentinel' }, both)).resolves.toMatchObject({ byDisease: [], confirmedDiagnoses: 0 });
  for (const diseaseId of ['hidden-disease', 'unused', 'unknown']) {
    await expect(service.read({ diseaseId }, both)).rejects.toMatchObject({
      status: 403, code: 'FORBIDDEN', message: 'The requested reporting scope is unavailable.',
    });
  }
});

it('reattributes one applied Capture revision at its original date without changing Cases results', async () => {
  const evidence = new PracticeDashboardEvidence();
  const original = evidence.original.bind(evidence);
  const pending = create(new EffectiveDashboardRepository(fixtures, {
    original,
    applications: start => evidence.applications(start).map(event => ({
      ...event, evidence: { ...event.evidence, appliedAt: '2026-10-25T14:00:00Z' },
    })),
  }));
  const duplicated = create(new EffectiveDashboardRepository(fixtures, {
    original, applications: start => evidence.applications(start).flatMap(event => [event, event]),
  }));
  const originalView = await create(fixtures).read(day('2026-10-02'), one);
  const applied = await duplicated.read(day('2026-10-02'), one);
  expect((await pending.read(day('2026-10-02'), one)).byDisease).toEqual(originalView.byDisease);
  expect(originalView.byDisease).toEqual([expect.objectContaining({ id: 'disease-02', suspected: 1, confirmed: 0 })]);
  expect(applied.byDisease).toEqual([expect.objectContaining({ id: 'disease-01', suspected: 1, confirmed: 0 })]);
  expect(applied.trend).toEqual(originalView.trend);
  const [before, after] = await Promise.all([create(fixtures).read({}, both), duplicated.read({}, both)]);
  expect(after.diagnoses).toEqual(before.diagnoses);
  expect(after.confirmedDiagnoses).toBe(before.confirmedDiagnoses);
});

it('projects only public disease identity and label even if fixture metadata contains private fields', async () => {
  const source = effective();
  const repo: ExactDashboardRepository = {
    exactPairCatalogue: workspace => source.exactPairCatalogue(workspace),
    async readReports(request) {
      const data = await source.readReports(request);
      return { ...data, catalog: data.catalog.map(disease => ({ ...disease, privateNote: 'sentinel' })) };
    },
  };
  const result = await create(repo).read({}, both);
  expect(result.diagnoses.rows).toHaveLength(1);
  expect(result.diagnoses.rows[0].disease).toEqual({ id: 'disease-02', name: 'Grey blight' });
  expect(result.byDisease.every(row => !('privateNote' in row))).toBe(true);
});

it('paginates distinct diagnosis events with stable ties and rejects incompatible or foreign cursors', async () => {
  const repo: ExactDashboardRepository = {
    exactPairCatalogue: workspace => fixtures.exactPairCatalogue(workspace),
    async readReports(request) {
      const data = await fixtures.readReports(request);
      const current = data.diagnoses.find(row => row.id === 'diag-02');
      return {
        ...data,
        diagnoses: current ? [...data.diagnoses, { ...current, id: 'diag-03' }, current,
          { ...current, id: 'missing-link', referralId: 'not-present' }] : data.diagnoses,
      };
    },
  };
  const service = create(repo);
  const first = await service.read({ limit: '1', granularity: 'day' }, both);
  const cursor = first.diagnoses.nextCursor!;
  const version = first.meta.snapshotId;
  expect(first.confirmedDiagnoses).toBe(2);
  expect(first.diagnoses.rows.map(row => row.id)).toEqual(['diag-02']);
  expect(cursor).toBeTruthy();
  const next = await service.read({ limit: '1', granularity: 'day', cursor, version }, both);
  expect(next.diagnoses.rows.map(row => row.id)).toEqual(['diag-03']);
  expect(next.diagnoses.nextCursor).toBeNull();
  expect(next.confirmedDiagnoses).toBe(first.confirmedDiagnoses);
  expect(next.trend).toEqual(first.trend);
  for (const query of [{ limit: '2', cursor }, { limit: '1', granularity: 'week', cursor }, { limit: '1', cursor: 'tampered' }]) {
    await expect(service.read(query, both)).rejects.toMatchObject({ status: 400 });
  }
  await expect(service.read({ limit: '1', granularity: 'day', cursor }, other)).rejects.toMatchObject({ status: 400 });
  await expect(service.read({ limit: '1', granularity: 'week', cursor, version }, both)).rejects.toMatchObject({ status: 409 });
});

it('rejects snapshots from different actors, sessions, workspaces and grants even with identical reads', async () => {
  const trusted = await authority.evaluate(one, 'read') as Record<string, unknown>;
  let current = trusted;
  const reports = new ExactComparisonReportService(effective(), { evaluate: async () => current });
  const view = await reports.read({ query: '  DIV-01 ' }, one);
  await expect(reports.read({ query: 'div-01', version: view.meta.snapshotId }, one)).resolves.toEqual(view);
  for (const change of [{ actorId: 'other' }, { sessionId: 'other' }, { revision: 'other' }]) {
    current = { ...trusted, ...change };
    await expect(reports.read({ query: 'div-01', version: view.meta.snapshotId }, one)).rejects.toMatchObject({ status: 409 });
  }
  await expect(create().read({ query: 'div-01', version: view.meta.snapshotId }, both)).rejects.toMatchObject({ status: 409 });
  await expect(create().read({ version: 'practice-v1' }, one)).rejects.toMatchObject({ status: 409 });
});

it('keeps concurrent workspaces isolated and independent catalogue behavior intact', async () => {
  const service = create();
  const [first, second, shared] = await Promise.all([service.read({}, one), service.read({}, other), service.read({}, both)]);
  expect(new Set([first.meta.snapshotId, second.meta.snapshotId, shared.meta.snapshotId]).size).toBe(3);
  expect(first.confirmedDiagnoses).toBe(0);
  expect(second.confirmedDiagnoses).toBe(1);
  expect(shared.confirmedDiagnoses).toBe(1);
  const legacy = await new AnalyticsReportsService(fixtures).read('suspected-vs-confirmed', day('2026-09-01'), { kind: 'fixture-only' });
  expect(legacy).toMatchObject({ byDisease: expect.arrayContaining([expect.objectContaining({ id: 'disease-01', suspected: 0, confirmed: 0 })]) });
});

it.each(['revoked', 'changed', 'unavailable'] as const)('withholds the report when release authority is %s', async change => {
  const principal = await authority.evaluate(one, 'read') as Record<string, unknown>;
  const evaluate = async (_credential: string | undefined, stage: 'read' | 'release') => {
    if (stage === 'read') return principal;
    if (change === 'unavailable') throw new Error('private diagnostic');
    if (change === 'revoked') return { ...principal, revoked: true };
    return { ...principal, pairs: [{ estateId: 'est-02', divisionId: 'div-03' }] };
  };
  await expect(new ExactComparisonReportService(effective(), { evaluate }).read({}, one))
    .rejects.toMatchObject({ status: change === 'revoked' ? 401 : change === 'changed' ? 403 : 503 });
});
