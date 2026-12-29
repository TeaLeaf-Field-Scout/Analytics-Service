import { EffectiveDashboardRepository, PracticeDashboardEvidence } from '../infrastructure/effective-dashboard.repository.js';
import { FixtureAnalyticsRepository } from '../infrastructure/fixture-analytics.repository.js';
import { SyntheticDashboardAuthority } from '../infrastructure/synthetic-dashboard-authority.js';
import { AnalyticsReportsService } from './analytics-reports.service.js';
import type { ExactDashboardRepository } from './exact-dashboard.service.js';
import { ExactBottlenecksReportService } from './exact-bottlenecks-report.service.js';
import { ExactComparisonReportService } from './exact-comparison-report.service.js';

const one = 'Bearer phase2c-allow';
const both = 'Bearer phase2c-multiple';
const other = 'Bearer phase2c-other';
const authority = new SyntheticDashboardAuthority({ NODE_ENV: 'test', ANALYTICS_SYNTHETIC_EXACT_DASHBOARD: 'true' });
const fixtures = new FixtureAnalyticsRepository();
const effective = () => new EffectiveDashboardRepository(fixtures, new PracticeDashboardEvidence());
const create = (repo: ExactDashboardRepository = effective()) => new ExactBottlenecksReportService(repo, authority);
const day = (date: string) => ({ period: 'custom', from: date, to: date });

beforeEach(() => { vi.stubEnv('NODE_ENV', 'test'); });
afterEach(() => vi.unstubAllEnvs());

it.each([
  ['phase2c-denied', 403], ['phase2c-invalid', 401], ['phase2c-expired', 401], ['phase2c-revoked', 401],
  ['phase2c-unavailable', 503], ['phase2c-malformed', 503], ['phase2c-empty', 403],
] as const)('rejects authority scenario %s before repository access', async (scenario, status) => {
  const repo = effective();
  const read = vi.spyOn(repo, 'readReports');
  await expect(create(repo).read({}, 'Bearer ' + scenario)).rejects.toMatchObject({ status });
  expect(read).not.toHaveBeenCalled();
});

it.each([
  [{ estateId: 'est-02' }, one, 403], [{ divisionId: 'div-02' }, one, 403],
  [{ estateId: 'est-01', divisionId: 'div-03' }, both, 403], [{ sort: 'overdue' }, one, 400],
  [{ statuses: 'submitted' }, one, 400], [{ limit: '0', granularity: 'day' }, one, 400],
] as const)('rejects unauthorized or unsupported query %# before reading', async (filters, token, status) => {
  const repo = effective();
  const read = vi.spyOn(repo, 'readReports');
  await expect(create(repo).read(filters, token)).rejects.toMatchObject({ status });
  expect(read).not.toHaveBeenCalled();
});

it('fails closed before reading when a Division ID resolves to two parents', async () => {
  const repo = effective();
  const catalogue = repo.exactPairCatalogue('synthetic-workspace-one');
  vi.spyOn(repo, 'exactPairCatalogue').mockReturnValue({
    ...catalogue, divisions: [...catalogue.divisions, { estateId: 'est-02', id: 'div-01' }],
  });
  const read = vi.spyOn(repo, 'readReports');
  await expect(create(repo).read({}, one)).rejects.toMatchObject({ status: 503 });
  expect(read).not.toHaveBeenCalled();
});

it('keeps current open populations and weighted means isolated across simultaneous workspaces', async () => {
  const repo = create();
  const [first, second, combined] = await Promise.all([repo.read({}, one), repo.read({}, other), repo.read({}, both)]);
  expect(combined.open).toBe(first.open + second.open);
  expect(combined.open).toBeGreaterThan(0);
  expect(combined.queue.rows.map(row => [row.estateId, row.divisionId]).sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))).toEqual(
    [...first.queue.rows, ...second.queue.rows].map(row => [row.estateId, row.divisionId]).sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1])),
  );
  expect(new Set(combined.queue.rows.map(row => row.id)).size).toBe(combined.open);
  const sum = combined.queue.rows.reduce((ages, row) => ages + row.ageDays, 0);
  expect(combined.averageOpenAgeDays).toBe(sum / combined.open);
  expect(combined.byDivision.map(row => [row.estateId, row.id])).toEqual([['est-01', 'div-01'], ['est-02', 'div-03']]);
  expect(JSON.stringify(combined)).not.toMatch(/waitingOverSevenDays|overdue|slaCompliance|diagnosis/i);
  const independent = await new AnalyticsReportsService(fixtures).read('bottlenecks', {}, { kind: 'fixture-only' });
  expect(independent).toHaveProperty('waitingOverSevenDays');
  expect(independent).toMatchObject({ queue: { rows: expect.arrayContaining([expect.objectContaining({ overdue: true })]) } });
});

it('drops unauthorized histories and workload before age, search and aggregation', async () => {
  const broad = await fixtures.readReports({ scope: { kind: 'fixture-only' } });
  const hidden = broad.observations.find(row => row.id === 'obs-02')!;
  const repo: ExactDashboardRepository = {
    exactPairCatalogue: workspace => fixtures.exactPairCatalogue(workspace),
    async readReports(request) {
      const data = await fixtures.readReports(request);
      return {
        ...data,
        divisions: [...data.divisions, { id: 'div-02', estateId: 'est-01', name: 'Hidden workload sentinel' }],
        observations: [...data.observations, { ...hidden, capturedAt: '2026-09-25T06:30:00Z' }],
        reviewHistory: [...data.reviewHistory, ...broad.reviewHistory.filter(row => row.observationId === hidden.id)],
      };
    },
  };
  const actual = await create(repo).read({}, one);
  const expected = await create(fixtures).read({}, one);
  expect(actual.open).toBe(expected.open);
  expect(actual.averageOpenAgeDays).toBe(expected.averageOpenAgeDays);
  expect(actual.queue.rows).toEqual(expected.queue.rows);
  expect(actual.byDivision).toEqual(expected.byDivision);
  expect(JSON.stringify(actual.queue)).not.toMatch(/obs-02|Hidden workload sentinel/);
  await expect(create(repo).read({ query: 'Hidden workload sentinel' }, one)).resolves.toMatchObject({ open: 0, averageOpenAgeDays: null, byDivision: [] });
});

it('uses one state, the source sequence tie-breaker and the pinned Colombo capture age', async () => {
  const repo: ExactDashboardRepository = {
    exactPairCatalogue: workspace => fixtures.exactPairCatalogue(workspace),
    async readReports(request) {
      const data = await fixtures.readReports(request);
      const event = data.reviewHistory.find(row => row.observationId === 'obs-01')!;
      const first = { ...event, effectiveOn: '2026-10-23', sequence: 2, status: 'correction_requested' as const };
      const current = { ...first, sequence: 3, status: 'in_review' as const, correctionApprovalPending: true };
      return { ...data, reviewHistory: [
        ...data.reviewHistory, current, first, current, { ...current, effectiveOn: '2026-10-25', status: 'verified' as const },
      ] };
    },
  };
  const service = create(repo);
  const report = await service.read(day('2026-10-02'), one);
  expect(report.open).toBe(1);
  expect(report.pendingCorrectionApprovals).toBe(1);
  expect(report.averageOpenAgeDays).toBe(22);
  expect(report.averageAgeByStatus).toMatchObject({ in_review: 22, correction_requested: null });
  expect(report.queue.rows).toEqual([expect.objectContaining({ id: 'obs-01', status: 'in_review', ageDays: 22 })]);
  await expect(service.read({ ...day('2026-10-02'), version: report.meta.snapshotId }, one)).resolves.toEqual(report);
});

it.each(['missing', 'conflicting'] as const)('withholds results with %s applicable Review state', async scenario => {
  const repo: ExactDashboardRepository = {
    exactPairCatalogue: workspace => fixtures.exactPairCatalogue(workspace),
    async readReports(request) {
      const data = await fixtures.readReports(request);
      const event = data.reviewHistory.find(row => row.observationId === 'obs-01')!;
      return { ...data, reviewHistory: scenario === 'missing'
        ? data.reviewHistory.filter(row => row.observationId !== 'obs-01')
        : [...data.reviewHistory, { ...event, status: 'flagged' as const }],
      };
    },
  };
  await expect(create(repo).read(day('2026-10-02'), one)).rejects.toMatchObject({ status: 503 });
});

it('distinguishes zero capture age from missing ages and an empty workload', async () => {
  const repo: ExactDashboardRepository = {
    exactPairCatalogue: workspace => fixtures.exactPairCatalogue(workspace),
    async readReports(request) {
      const data = await fixtures.readReports(request);
      return { ...data, observations: data.observations.map(row => row.id === 'obs-01'
        ? { ...row, capturedAt: '2026-10-24T06:30:00Z' }
        : { ...row, capturedAt: row.id === 'obs-05' ? '2026-10-24T17:00:00Z' : '' }) };
    },
  };
  const service = create(repo);
  const result = await service.read(day('2026-10-24'), one);
  expect(result).toMatchObject({ open: 1, averageOpenAgeDays: 0, queue: { rows: [{ id: 'obs-01', ageDays: 0 }] } });
  await expect(service.read(day('2026-10-02'), one)).resolves.toMatchObject({ open: 0, averageOpenAgeDays: null, queue: { rows: [] } });
});

it('filters on one applied Capture revision without resetting Review state or age', async () => {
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
  const query = day('2026-10-02');
  const prior = await pending.read({ ...query, diseaseId: 'disease-02' }, one);
  const applied = await duplicate.read({ ...query, diseaseId: 'disease-01' }, one);
  expect(prior.queue.rows).toEqual([expect.objectContaining({ id: 'obs-01', ageDays: 22, status: 'submitted' })]);
  expect(applied.queue.rows).toEqual([{ ...prior.queue.rows[0], suspectedDisease: expect.objectContaining({ id: 'disease-01' }) }]);
  expect(applied.open).toBe(1);
  for (const diseaseId of ['disease-02', 'unknown']) {
    await expect(duplicate.read({ ...query, diseaseId }, one)).rejects.toMatchObject({ status: 403 });
  }
});

it('paginates stable capture ages and rejects foreign cursors and incompatible versions', async () => {
  const reports = create();
  const first = await reports.read({ limit: '1' }, both);
  const { nextCursor } = first.queue;
  expect(nextCursor).toBeTruthy();
  const cursor = nextCursor!;
  const version = first.meta.snapshotId;
  const second = await reports.read({ limit: '1', version, cursor }, both);
  expect(second.open).toBe(first.open);
  expect(second.averageOpenAgeDays).toBe(first.averageOpenAgeDays);
  expect(second.queue.rows[0].id).not.toBe(first.queue.rows[0].id);
  await expect(reports.read({ limit: '1', cursor }, other)).rejects.toMatchObject({ status: 400 });
  await expect(reports.read({ limit: '1', cursor: 'tampered' }, both)).rejects.toMatchObject({ status: 400 });
  await expect(new ExactComparisonReportService(effective(), authority).read({ limit: '1', cursor }, both)).rejects.toMatchObject({ status: 400 });
  await expect(reports.read({ version, limit: '2' }, both)).rejects.toMatchObject({ status: 409 });
  await expect(reports.read({ ...day('2026-10-24'), version, limit: '1' }, both)).rejects.toMatchObject({ status: 409 });
  await expect(create().read({ version, limit: '1' }, both)).rejects.toMatchObject({ status: 409 });
});

it('rejects snapshot reuse after actor, session or grant revision changes', async () => {
  const original = await authority.evaluate(one, 'read') as Record<string, unknown>;
  let current = original;
  const report = new ExactBottlenecksReportService(effective(), { evaluate: async () => current });
  const initial = await report.read({}, one);
  for (const change of [{ actorId: 'different' }, { sessionId: 'different' }, { revision: 'different' }]) {
    current = { ...original, ...change };
    await expect(report.read({ version: initial.meta.snapshotId }, one)).rejects.toMatchObject({ status: 409 });
  }
});

it.each(['revoked', 'changed', 'unavailable'] as const)('withholds workload when authorization is %s at release', async change => {
  const principal = await authority.evaluate(one, 'read') as Record<string, unknown>;
  const evaluate = async (_token: string | undefined, stage: 'read' | 'release') => {
    if (stage === 'read') return principal;
    if (change === 'unavailable') throw new Error('private detail');
    if (change === 'revoked') return { ...principal, revoked: true };
    return { ...principal, pairs: [{ estateId: 'est-02', divisionId: 'div-03' }] };
  };
  await expect(new ExactBottlenecksReportService(effective(), { evaluate }).read({}, one))
    .rejects.toMatchObject({ status: change === 'revoked' ? 401 : change === 'changed' ? 403 : 503 });
});
