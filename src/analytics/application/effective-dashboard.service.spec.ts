import { EffectiveDashboardRepository, PracticeDashboardEvidence } from '../infrastructure/effective-dashboard.repository.js';
import { FixtureAnalyticsRepository } from '../infrastructure/fixture-analytics.repository.js';
import { SyntheticDashboardAuthority } from '../infrastructure/synthetic-dashboard-authority.js';
import { ExactDashboardService } from './exact-dashboard.service.js';
import type { ReportReadRequest } from './analytics.repository.js';

const enabled = { NODE_ENV: 'test', ANALYTICS_SYNTHETIC_EXACT_DASHBOARD: 'true' };
const token = 'Bearer phase2c-allow';
const request: ReportReadRequest = {
  scope: { kind: 'exact-dashboard', workspaceId: 'synthetic-workspace-one',
    pairs: [{ estateId: 'est-01', divisionId: 'div-01' }] },
};

describe('Protected Dashboard effective revision reporting', () => {
  let fixtures: FixtureAnalyticsRepository;
  let baseline: ExactDashboardService;
  let repository: EffectiveDashboardRepository;
  let revised: ExactDashboardService;

  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'test');
    fixtures = new FixtureAnalyticsRepository();
    repository = new EffectiveDashboardRepository(fixtures, new PracticeDashboardEvidence());
    const authority = new SyntheticDashboardAuthority(enabled);
    baseline = new ExactDashboardService(fixtures, authority);
    revised = new ExactDashboardService(repository, authority);
  });

  afterEach(() => vi.unstubAllEnvs());

  it('uses the applied disease once without changing totals, trend, workflow or diagnosis data', async () => {
    const oldRows = await fixtures.readReports(request);
    const newRows = await repository.readReports(request);
    const old = oldRows.observations.find(row => row.id === 'obs-01')!;
    const after = newRows.observations.filter(row => row.id === old.id);
    expect(after).toEqual([{ ...old, suspectedDiseaseId: 'disease-01' }]);
    expect(old.suspectedDiseaseId).not.toBe('disease-01');
    expect(newRows.observations.length).toBe(oldRows.observations.length);
    expect(newRows.diagnoses).toEqual(oldRows.diagnoses);
    expect(newRows.reviewHistory).toEqual(oldRows.reviewHistory);

    const beforeReport = await baseline.read({}, token);
    const report = await revised.read({}, token);
    expect(report.totalObservations).toBe(beforeReport.totalObservations);
    expect(report.totalObservations).toBeGreaterThan(0);
    expect(report.estateSummaries.map(row => [row.id, row.totalObservations]))
      .toEqual(beforeReport.estateSummaries.map(row => [row.id, row.totalObservations]));
    const divisionFilter = { estateId: 'est-01', divisionId: 'div-01' };
    const division = await revised.read(divisionFilter, token);
    expect(division.totalObservations).toBe((await baseline.read(divisionFilter, token)).totalObservations);
    expect(report.trend).toEqual(beforeReport.trend);
    expect(report.countsByStatus).toEqual(beforeReport.countsByStatus);
    expect(report.confirmedDiagnoses).toBe(beforeReport.confirmedDiagnoses);
    const count = (rows: typeof report.suspectedByDisease, id: string) => rows.find(row => row.id === id)?.count ?? 0;
    expect(count(report.suspectedByDisease, 'disease-01'))
      .toBe((count(beforeReport.suspectedByDisease, 'disease-01') ?? 0) + 1);
    expect(count(report.suspectedByDisease, old.suspectedDiseaseId!))
      .toBe((count(beforeReport.suspectedByDisease, old.suspectedDiseaseId!) ?? 0) - 1);
  });

  it('attributes the effective revision to the original capture day, not its application day', async () => {
    const original = (await fixtures.readReports(request)).observations.find(row => row.id === 'obs-01')!;
    const duringCapture = await revised.read({
      period: 'custom', from: original.observedOn, to: original.observedOn, granularity: 'day',
      diseaseId: 'disease-01',
    }, token);
    const before = await baseline.read({
      period: 'custom', from: original.observedOn, to: original.observedOn, granularity: 'day',
      diseaseId: 'disease-01',
    }, token);
    expect(duringCapture.totalObservations).toBe(before.totalObservations + 1);
    expect(duringCapture.trend.buckets[0].count).toBe(before.trend.buckets[0].count + 1);
  });

  it('never evaluates out-of-scope revision evidence and denies a cross-pair filter', async () => {
    const evidence = new PracticeDashboardEvidence();
    const applications = vi.spyOn(evidence, 'applications');
    const dashboard = new ExactDashboardService(
      new EffectiveDashboardRepository(fixtures, evidence),
      new SyntheticDashboardAuthority(enabled),
    );
    const report = await dashboard.read({}, 'Bearer phase2c-other');
    expect(report.estateSummaries.map(row => row.id)).toEqual(['est-02']);
    expect(applications).toHaveBeenCalled();
    expect(applications.mock.calls.every(([row]) => row.estateId === 'est-02')).toBe(true);
    await expect(dashboard.read(
      { estateId: 'est-01', divisionId: 'div-03' }, 'Bearer phase2c-multiple',
    )).rejects.toMatchObject({ status: 403 });
  });

  it.each(['duplicate', 'future', 'gap'] as const)(
    'keeps scoped Dashboard counts stable for a %s delivery',
    async scenario => {
      const source = new PracticeDashboardEvidence();
      const evidence = {
        original: source.original.bind(source),
        applications: (initial: ReturnType<PracticeDashboardEvidence['original']>) => {
          const [correction] = source.applications(initial);
          if (!correction) return [];
          if (scenario === 'duplicate') return [correction, correction];
          return [scenario === 'future'
            ? { ...correction, evidence: { ...correction.evidence, appliedAt: '2026-10-25T14:00:00Z' } }
            : { ...correction, evidence: { ...correction.evidence, revisionNumber: 4 } }];
        },
      };
      const dashboard = new ExactDashboardService(
        new EffectiveDashboardRepository(fixtures, evidence), new SyntheticDashboardAuthority(enabled),
      );
      const actual = await dashboard.read({}, token);
      const expected = await (scenario === 'duplicate' ? revised : baseline).read({}, token);
      expect(actual.totalObservations).toBe(expected.totalObservations);
      expect(actual.trend).toEqual(expected.trend);
      expect(actual.suspectedByDisease).toEqual(expected.suspectedByDisease);
      expect(actual).not.toHaveProperty('inbox');
    },
  );

  it('accepts a later valid application after a duplicate fixture delivery', async () => {
    const source = new PracticeDashboardEvidence();
    const evidence = {
      original: source.original.bind(source),
      applications: (initial: ReturnType<PracticeDashboardEvidence['original']>) => {
        const [second] = source.applications(initial);
        if (!second) return [];
        return [second, second, {
          aggregateVersion: 55, previousAggregateVersion: second.aggregateVersion,
          evidence: {
            ...second.evidence, evidenceId: 'synthetic third delivery', revisionId: 'synthetic third revision',
            revisionNumber: 3, previousRevisionId: second.evidence.revisionId,
            suspectedDiseaseId: 'disease-107', appliedAt: '2026-10-24T14:30:00Z',
          },
        }];
      },
    };
    const projected = await new EffectiveDashboardRepository(fixtures, evidence).readReports(request);
    expect(projected.observations.filter(row => row.id === 'obs-01'))
      .toEqual([expect.objectContaining({ suspectedDiseaseId: 'disease-107' })]);
  });

  it('preserves the independent fixture and rejects nonprotected entry to the revision adapter', async () => {
    const before = await fixtures.readReports({ scope: { kind: 'fixture-only' } });
    await revised.read({}, token);
    expect(await fixtures.readReports({ scope: { kind: 'fixture-only' } })).toEqual(before);
    await expect(repository.readReports({ scope: { kind: 'fixture-only' } })).rejects.toMatchObject({ status: 403 });
  });
});
