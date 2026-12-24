import { PracticeDashboardEvidence, EffectiveDashboardRepository } from '../infrastructure/effective-dashboard.repository.js';
import { FixtureAnalyticsRepository } from '../infrastructure/fixture-analytics.repository.js';
import { SyntheticDashboardAuthority } from '../infrastructure/synthetic-dashboard-authority.js';
import { AnalyticsReportsService } from './analytics-reports.service.js';
import type { ExactDashboardRepository } from './exact-dashboard.service.js';
import { ExactObservationReportService } from './exact-observation-report.service.js';
import { ExactEstateReportService } from './exact-estate-report.service.js';
import { ExactDivisionReportService } from './exact-division-report.service.js';

const one = 'Bearer phase2c-allow';
const both = 'Bearer phase2c-multiple';
const other = 'Bearer phase2c-other';
const authority = new SyntheticDashboardAuthority({ NODE_ENV: 'test', ANALYTICS_SYNTHETIC_EXACT_DASHBOARD: 'true' });
const fixtures = new FixtureAnalyticsRepository();
const effective = () => new EffectiveDashboardRepository(fixtures, new PracticeDashboardEvidence());
const create = (repo: ExactDashboardRepository = effective()) => new ExactObservationReportService(repo, authority);

beforeEach(() => { vi.stubEnv('NODE_ENV', 'test'); });
afterEach(() => vi.unstubAllEnvs());

it.each([
  ['phase2c-denied', 403], ['phase2c-invalid', 401], ['phase2c-expired', 401],
  ['phase2c-revoked', 401], ['phase2c-unavailable', 503], ['phase2c-malformed', 503], ['phase2c-empty', 403],
] as const)('rejects unavailable or insufficient authority scenario %s before reading', async (scenario, status) => {
  const repo = effective();
  const read = vi.spyOn(repo, 'readReports');
  await expect(create(repo).read({}, 'Bearer ' + scenario)).rejects.toMatchObject({ status });
  expect(read).not.toHaveBeenCalled();
});

it.each([
  [{ estateId: 'est-02' }, one, 403], [{ divisionId: 'div-02' }, one, 403],
  [{ estateId: 'est-01', divisionId: 'div-03' }, both, 403],
  [{ observationId: 'obs-02' }, one, 400], [{ statuses: 'verified' }, one, 400],
  [{ sort: 'name', direction: 'asc' }, one, 400], [{ limit: '1', cursor: 'other' }, one, 400],
  [{ period: 'custom', from: '2026-10-03', to: '2026-10-02' }, one, 400],
] as const)('rejects unauthorized or unsupported filter %# before reading', async (query, token, status) => {
  const repo = effective();
  const read = vi.spyOn(repo, 'readReports');
  await expect(create(repo).read(query, token)).rejects.toMatchObject({ status });
  expect(read).not.toHaveBeenCalled();
});

it.each(['ambiguous', 'omitted', 'unknown', 'role only'] as const)('fails closed on %s scope', async scenario => {
  const repo = effective();
  const valid = await authority.evaluate(one, 'read') as Record<string, unknown>;
  const catalogue = repo.exactPairCatalogue('synthetic-workspace-one');
  if (scenario === 'ambiguous') {
    vi.spyOn(repo, 'exactPairCatalogue').mockReturnValue({
      ...catalogue, divisions: [...catalogue.divisions, { id: 'div-01', estateId: 'est-02' }],
    });
  }
  const evaluate = async () => scenario === 'ambiguous' ? valid
    : scenario === 'role only' ? { ...valid, permissions: [], role: 'Administrator' }
    : { ...valid, pairs: [{ estateId: 'est-01', divisionId: scenario === 'unknown' ? 'div-unknown' : undefined }] };
  const read = vi.spyOn(repo, 'readReports');
  await expect(new ExactObservationReportService(repo, { evaluate }).read({}, one))
    .rejects.toMatchObject({ status: scenario === 'role only' ? 403 : 503 });
  expect(read).not.toHaveBeenCalled();
});

it('returns one report-safe row per authorized record across concurrent workspaces', async () => {
  const reports = create();
  const [first, second, shared] = await Promise.all([reports.read({}, one), reports.read({}, other), reports.read({}, both)]);
  expect(new Set(shared.rows.map(row => row.estateId + '/' + row.divisionId))).toEqual(new Set(['est-01/div-01', 'est-02/div-03']));
  expect(shared.rows).toHaveLength(shared.totalObservations);
  expect(shared.rows).toHaveLength(first.rows.length + second.rows.length);
  expect(new Set(shared.rows.map(row => row.id)).size).toBe(shared.rows.length);
  expect(shared.rows).toEqual(expect.arrayContaining([...first.rows, ...second.rows]));
  for (const row of shared.rows) {
    expect(Object.keys(row).sort()).toEqual([
      'capturedAt', 'divisionId', 'divisionName', 'estateId', 'estateName', 'id', 'status', 'suspectedDisease',
    ]);
  }
  expect(shared.rows.some(row => row.status === 'verified')).toBe(true);
  expect(shared.rows.some(row => row.status === 'referred')).toBe(true);
  expect(shared).not.toHaveProperty('nextCursor');
  expect(shared.estates.every(estate => !('suspectedByDisease' in estate))).toBe(true);
  const independent = await new AnalyticsReportsService(fixtures).read('observations', {}, { kind: 'fixture-only' });
  expect(independent).not.toHaveProperty('rows');
});

it('filters out unauthorized observation data before search, totals and rendering inputs', async () => {
  const broad = await fixtures.readReports({ scope: { kind: 'fixture-only' } });
  const hidden = broad.observations.find(row => row.divisionId === 'div-02')!;
  const repo: ExactDashboardRepository = {
    exactPairCatalogue: workspace => fixtures.exactPairCatalogue(workspace),
    async readReports(request) {
      const valid = await fixtures.readReports(request);
      return {
        ...valid,
        divisions: [...valid.divisions, { id: 'div-02', estateId: 'est-01', name: 'Hidden location sentinel' }],
        observations: [
          ...valid.observations.map(row => ({ ...row, workerId: 'private person', imagePath: 'private image', correction: 'private revision' })),
          { ...hidden, id: 'hidden-observation', suspectedDiseaseId: 'disease-hidden' },
        ],
        catalog: [...valid.catalog, { id: 'disease-hidden', name: 'Hidden disease sentinel' }],
        reviewHistory: [...valid.reviewHistory, ...broad.reviewHistory.filter(row => row.observationId === hidden.id)
          .map(row => ({ ...row, observationId: 'hidden-observation' }))],
      };
    },
  };
  const reports = create(repo);
  const baseline = await create(fixtures).read({}, one);
  const actual = await reports.read({}, one);
  expect(actual.rows).toEqual(baseline.rows);
  expect(actual.totalObservations).toBe(baseline.totalObservations);
  expect(JSON.stringify(actual)).not.toMatch(/hidden|private/i);
  await expect(reports.read({ query: 'Hidden location' }, one)).resolves.toMatchObject({ rows: [], totalObservations: 0 });
});

it('keeps exactly one effective Capture revision and retains its Review status, location and capture time', async () => {
  const evidence = new PracticeDashboardEvidence();
  const original = evidence.original.bind(evidence);
  const pending = create(new EffectiveDashboardRepository(fixtures, {
    original,
    applications: start => evidence.applications(start).map(event => ({
      ...event, evidence: { ...event.evidence, appliedAt: '2026-10-25T14:00:00Z' },
    })),
  }));
  const duplicate = create(new EffectiveDashboardRepository(fixtures, {
    original, applications: start => evidence.applications(start).flatMap(event => [event, event]),
  }));
  const query = { estateId: 'est-01', divisionId: 'div-01', period: 'custom', from: '2026-10-02', to: '2026-10-02' };
  const baseline = await create(fixtures).read(query, one);
  expect(baseline.rows).toHaveLength(1);
  expect((await pending.read(query, one)).rows).toEqual(baseline.rows);
  const actual = await duplicate.read(query, one);
  expect(actual.totalObservations).toBe(baseline.totalObservations);
  expect(actual.rows).toEqual([{
    ...baseline.rows[0], suspectedDisease: expect.objectContaining({ id: 'disease-01' }),
  }]);
  expect(actual.rows[0].suspectedDisease).not.toEqual(baseline.rows[0].suspectedDisease);
});

it('sorts by capture instant and opaque ID and binds snapshots to normalized inputs', async () => {
  const original = effective();
  const service = create({
    exactPairCatalogue: workspace => original.exactPairCatalogue(workspace),
    async readReports(request) {
      const data = await original.readReports(request);
      const [first, second, ...others] = data.observations;
      return { ...data, observations: [{ ...second, capturedAt: first.capturedAt }, first, ...others] };
    },
  });
  const report = await service.read({ query: '  DIV-0  ', granularity: 'day' }, both);
  expect(report.rows.length).toBeGreaterThan(1);
  const expected = [...report.rows].sort((a, b) => b.capturedAt.localeCompare(a.capturedAt) || a.id.localeCompare(b.id));
  expect(report.rows).toEqual(expected);
  expect(report.rows.some((row, index) => row.capturedAt === report.rows[index + 1]?.capturedAt)).toBe(true);
  const version = report.meta.snapshotId;
  await expect(service.read({ query: 'div-0', granularity: 'day', version }, both)).resolves.toEqual(report);
  await expect(service.read({ query: 'div-0', granularity: 'week', version }, both)).rejects.toMatchObject({ status: 409 });
  await expect(create().read({ query: 'div-0', granularity: 'day', version }, both)).rejects.toMatchObject({ status: 409 });
});

it('rejects Dashboard, Estate, Division and other-workspace versions', async () => {
  const repo = effective();
  const reports = create(repo);
  const [estates, divisions, foreign] = await Promise.all([
    new ExactEstateReportService(repo, authority).read({}, one),
    new ExactDivisionReportService(repo, authority).read({}, one),
    reports.read({}, other),
  ]);
  for (const version of ['practice-v1', estates.meta.snapshotId, divisions.meta.snapshotId, foreign.meta.snapshotId]) {
    await expect(reports.read({ version }, one)).rejects.toMatchObject({ status: 409 });
  }
});

it('rejects a prior snapshot with an otherwise valid changed actor, session or grant revision', async () => {
  const first = await authority.evaluate(one, 'read') as Record<string, unknown>;
  let current = first;
  const reports = new ExactObservationReportService(effective(), { evaluate: async () => current });
  const initial = await reports.read({}, one);
  for (const change of [{ actorId: 'new-actor' }, { sessionId: 'new-session' }, { revision: 'new-revision' }]) {
    current = { ...first, ...change };
    await expect(reports.read({ version: initial.meta.snapshotId }, one)).rejects.toMatchObject({ status: 409 });
  }
});

it.each(['revoked', 'scope changed', 'unavailable'] as const)('denies release when the authority is %s during the read', async change => {
  const repo = effective();
  const read = repo.readReports.bind(repo);
  let readComplete = false;
  vi.spyOn(repo, 'readReports').mockImplementation(async input => {
    const data = await read(input);
    readComplete = true;
    return data;
  });
  const session = await authority.evaluate(one, 'read') as Record<string, unknown>;
  const evaluate = async () => {
    if (!readComplete) return session;
    if (change === 'unavailable') throw new Error('private diagnostic');
    if (change === 'revoked') return { ...session, revoked: true };
    return { ...session, pairs: [{ estateId: 'est-02', divisionId: 'div-03' }] };
  };
  await expect(new ExactObservationReportService(repo, { evaluate }).read({}, one)).rejects.toMatchObject({
    status: change === 'revoked' ? 401 : change === 'scope changed' ? 403 : 503,
  });
});
