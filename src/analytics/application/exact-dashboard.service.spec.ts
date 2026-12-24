import { FixtureAnalyticsRepository } from '../infrastructure/fixture-analytics.repository.js';
import { PostgresAnalyticsReads } from '../infrastructure/postgres-analytics.reads.js';
import {
  SyntheticDashboardAuthority,
  syntheticDashboardEnabled,
} from '../infrastructure/synthetic-dashboard-authority.js';
import { ExactDashboardService } from './exact-dashboard.service.js';
import { REPORT_READ_PERMISSION, type DashboardAuthority, type PairCatalogue } from './exact-pair-authorization.js';

const enabled = { NODE_ENV: 'test', ANALYTICS_SYNTHETIC_EXACT_DASHBOARD: 'true' };
const bearer = (scenario: string) => 'Bearer phase2c-' + scenario;
const onePair = [{ estateId: 'est-01', divisionId: 'div-01' }];
const context = {
  kind: 'synthetic-session',
  actorId: 'synthetic-actor-one',
  workspaceId: 'synthetic-workspace-one',
  sessionId: 'synthetic-session-one',
  revision: 'synthetic-revision-one',
  expiresAt: Number.MAX_SAFE_INTEGER,
  revoked: false,
  permissions: [REPORT_READ_PERMISSION],
  syntheticReportEnabled: true,
  pairs: onePair,
};
const authorityReturning = (value: unknown): DashboardAuthority => ({
  evaluate: async () => value,
});

describe('Isolated exact-pair Dashboard', () => {
  let fixture: FixtureAnalyticsRepository;
  let service: ExactDashboardService;

  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'test');
    fixture = new FixtureAnalyticsRepository();
    service = new ExactDashboardService(fixture, new SyntheticDashboardAuthority(enabled));
  });

  afterEach(() => vi.unstubAllEnvs());

  it('accepts one exact pair and excludes unauthorized count and location metadata', async () => {
    const legacy = await fixture.readReports({ scope: { kind: 'fixture-only' } });
    const dashboard = await service.read({}, bearer('allow'));
    const expected = await fixture.readReports({
      scope: { kind: 'authorized', estateIds: ['est-01'], divisionIds: ['div-01'] },
    });
    expect(dashboard.totalObservations).toBe(expected.observations.length);
    expect(dashboard.totalObservations).toBeLessThan(legacy.observations.length);
    expect(dashboard.estateSummaries.map(row => row.id)).toEqual(['est-01']);
    const unauthorized = legacy.observations.filter(row => row.divisionId === 'div-02');
    expect(unauthorized.length).toBeGreaterThan(0);
    const verified = expected.observations.filter(row => row.status === 'verified').length;
    expect(dashboard.estateSummaries[0].totalObservations).toBe(expected.observations.length);
    expect(dashboard.estateSummaries[0].totalObservations)
      .toBeLessThan(expected.observations.length + unauthorized.length);
    expect(dashboard.verified).toBe(verified);
  });

  it('reapplies exact pairs when a substituted repository returns wider fixture data', async () => {
    const wider = await fixture.readReports({ scope: { kind: 'fixture-only' } });
    const expected = await service.read({}, bearer('allow'));
    const dashboard = new ExactDashboardService(
      {
        exactPairCatalogue: workspaceId => fixture.exactPairCatalogue(workspaceId),
        readReports: async () => wider,
      },
      new SyntheticDashboardAuthority(enabled),
    );
    const result = await dashboard.read({}, bearer('allow'));
    expect(result.totalObservations).toBe(expected.totalObservations);
    expect(result.estateSummaries).toEqual(expected.estateSummaries);
    expect(result.suspectedByDisease).toEqual(expected.suspectedByDisease);
    expect(result.trend).toEqual(expected.trend);
  });

  it('binds Dashboard cutoff versions to the current actor, session, workspace and pair scope', async () => {
    const first = await service.read({}, bearer('allow'));
    expect(first.meta.snapshotId).toMatch(/^dashboard-/);
    await expect(service.read({ version: first.meta.snapshotId, period: '7' }, bearer('allow')))
      .resolves.toMatchObject({ meta: { snapshotId: first.meta.snapshotId } });
    for (const scenario of ['multiple', 'other']) {
      await expect(service.read({ version: first.meta.snapshotId }, bearer(scenario))).rejects.toMatchObject({ status: 409 });
    }
    await expect(service.read({ version: 'practice-v1' }, bearer('allow'))).rejects.toMatchObject({ status: 409 });
  });

  it('omits the labels of catalogue entries absent from the authorized suspected population', async () => {
    const read = fixture.readReports.bind(fixture);
    vi.spyOn(fixture, 'readReports').mockImplementation(async query => {
      const dataset = await read(query);
      return { ...dataset, catalog: [...dataset.catalog, { id: 'disease-hidden', name: 'Unauthorized-only catalogue label' }] };
    });
    const report = await service.read({}, bearer('allow'));
    expect(JSON.stringify(report)).not.toMatch(/disease-hidden|Unauthorized-only catalogue label/);
    expect(report.suspectedByDisease.every(item => item.count > 0)).toBe(true);
    expect(report.estateSummaries.every(row => row.suspectedByDisease.every(item => item.count > 0))).toBe(true);
    for (const diseaseId of ['disease-hidden', 'unknown']) {
      await expect(service.read({ diseaseId }, bearer('allow'))).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    }
    const knownDisease = report.suspectedByDisease[0].id;
    await expect(service.read({ diseaseId: knownDisease, period: 'custom', from: '2026-09-01', to: '2026-09-01' }, bearer('allow')))
      .resolves.toMatchObject({ totalObservations: 0 });
  });

  it('aggregates multiple allowed pairs without adding neighboring Divisions', async () => {
    const token = bearer('multiple');
    const distinct = await service.read({}, token);
    const east = await service.read({ estateId: 'est-01', divisionId: 'div-01' }, token);
    const west = await service.read({ estateId: 'est-02', divisionId: 'div-03' }, token);
    expect(distinct.totalObservations).toBe(east.totalObservations + west.totalObservations);
    expect(distinct.estateSummaries.map(row => row.id).sort()).toEqual(['est-01', 'est-02']);
  });

  it.each([
    ['wrong Estate', { estateId: 'est-02' }, 'allow'],
    ['wrong Division', { divisionId: 'div-02' }, 'allow'],
    ['cross-pair filter', { estateId: 'est-01', divisionId: 'div-03' }, 'multiple'],
  ] as const)('rejects %s before reading reports', async (_, filters, scenario) => {
    const reads = vi.spyOn(fixture, 'readReports');
    await expect(service.read(filters, bearer(scenario))).rejects.toMatchObject({ status: 403 });
    expect(reads).not.toHaveBeenCalled();
  });

  it.each([
    ['omitted grants', undefined],
    ['missing Division', [{ estateId: 'est-01' }]],
    ['unknown Estate', [{ estateId: 'unknown', divisionId: 'div-01' }]],
    ['unknown Division', [{ estateId: 'est-01', divisionId: 'unknown' }]],
    ['invalid parent relationship', [{ estateId: 'est-01', divisionId: 'div-03' }]],
  ])('fails closed for %s', async (_, pairs) => {
    const reads = vi.spyOn(fixture, 'readReports');
    const dashboard = new ExactDashboardService(fixture, authorityReturning({ ...context, pairs }));
    await expect(dashboard.read({})).rejects.toMatchObject({ status: 503 });
    expect(reads).not.toHaveBeenCalled();
  });

  it('rejects ambiguous catalogue identifiers before reading reports', async () => {
    const catalogue = fixture.exactPairCatalogue(context.workspaceId);
    const reads = vi.spyOn(fixture, 'readReports');
    vi.spyOn(fixture, 'exactPairCatalogue').mockReturnValue({
      ...catalogue,
      divisions: [...catalogue.divisions, { id: 'div-01', estateId: 'est-02', name: 'Ambiguous synthetic division' }],
    });
    await expect(service.read({}, bearer('allow'))).rejects.toMatchObject({ status: 503 });
    expect(reads).not.toHaveBeenCalled();
  });

  it('preserves supplied opaque IDs, including case, punctuation and surrounding whitespace', async () => {
    const source = await fixture.readReports({ scope: { kind: 'fixture-only' } });
    const estateId = ' EST/opaque+X ';
    const divisionId = ' div:opaque/X? ';
    const pairs = [{ estateId, divisionId }];
    const catalogue: PairCatalogue = { estates: [{ id: estateId }], divisions: [{ id: divisionId, estateId }] };
    const readReports = vi.fn(async () => ({
      ...source,
      estates: [{ id: estateId, name: 'Synthetic estate' }],
      divisions: [{ id: divisionId, estateId, name: 'Synthetic division' }],
      observations: [], diagnoses: [], referrals: [], reviewHistory: [],
    }));
    const dashboard = new ExactDashboardService(
      { exactPairCatalogue: () => catalogue, readReports },
      authorityReturning({ ...context, pairs }),
    );
    const result = await dashboard.read({ estateId, divisionId });
    expect(readReports).toHaveBeenCalledWith(expect.objectContaining({
      scope: { kind: 'exact-dashboard', workspaceId: context.workspaceId, pairs },
      selection: expect.objectContaining({ estateId, divisionId }),
    }));
    expect(result.estateSummaries[0].id).toBe(estateId);
  });

  it.each([
    ['empty', 403], ['denied', 403], ['disabled', 403], ['export-only', 403],
    ['unknown-session', 401], ['expired', 401], ['revoked', 401],
    ['malformed', 503], ['unavailable', 503],
  ] as const)('rejects the %s scenario without a repository read', async (scenario, status) => {
    const reads = vi.spyOn(fixture, 'readReports');
    await expect(service.read({}, bearer(scenario))).rejects.toMatchObject({ status });
    expect(reads).not.toHaveBeenCalled();
  });

  it.each([['changed', 403], ['release-unavailable', 503]] as const)(
    'discards prepared output for the %s release decision', async (scenario, status) => {
      const reads = vi.spyOn(fixture, 'readReports');
      await expect(service.read({}, bearer(scenario))).rejects.toMatchObject({ status });
      expect(reads).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps consecutive users and workspaces isolated', async () => {
    const first = await service.read({}, bearer('allow'));
    const second = await service.read({}, bearer('other'));
    expect(first.estateSummaries.map(row => row.id)).toEqual(['est-01']);
    expect(second.estateSummaries.map(row => row.id)).toEqual(['est-02']);
    await expect(service.read({ estateId: 'est-01' }, bearer('other'))).rejects.toMatchObject({ status: 403 });
  });

  it('discards a report when the session is revoked while its repository read is pending', async () => {
    let releaseRead!: () => void;
    let readStarted!: () => void;
    const reading = new Promise<void>(resolve => { readStarted = resolve; });
    const waitForRevocation = new Promise<void>(resolve => { releaseRead = resolve; });
    let revoked = false;
    const dashboard = new ExactDashboardService(
      {
        exactPairCatalogue: workspaceId => fixture.exactPairCatalogue(workspaceId),
        readReports: async request => {
          readStarted();
          await waitForRevocation;
          return fixture.readReports(request);
        },
      },
      { evaluate: async () => ({ ...context, revoked }) },
    );
    const result = dashboard.read({});
    await reading;
    revoked = true;
    releaseRead();
    await expect(result).rejects.toMatchObject({ status: 401 });
  });

  it('isolates overlapping Dashboard requests across synthetic workspaces', async () => {
    let releaseFirst!: () => void;
    let firstStarted!: () => void;
    const started = new Promise<void>(resolve => { firstStarted = resolve; });
    const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
    const dashboard = new ExactDashboardService(
      {
        exactPairCatalogue: workspaceId => fixture.exactPairCatalogue(workspaceId),
        readReports: async request => {
          if (request.scope.kind === 'exact-dashboard' && request.scope.workspaceId === context.workspaceId) {
            firstStarted();
            await firstGate;
          }
          return fixture.readReports(request);
        },
      },
      new SyntheticDashboardAuthority(enabled),
    );
    const first = dashboard.read({}, bearer('allow'));
    await started;
    try {
      const second = await dashboard.read({}, bearer('other'));
      expect(second.estateSummaries.map(row => row.id)).toEqual(['est-02']);
    } finally {
      releaseFirst();
    }
    expect((await first).estateSummaries.map(row => row.id)).toEqual(['est-01']);
  });

  it('rejects a changed actor, session or workspace binding even when pairs are unchanged', async () => {
    for (const changed of [
      { actorId: 'synthetic-actor-two' },
      { sessionId: 'synthetic-session-two' },
      { workspaceId: 'synthetic-workspace-two' },
    ]) {
      const dashboard = new ExactDashboardService(
        { exactPairCatalogue: () => fixture.exactPairCatalogue(context.workspaceId), readReports: request => fixture.readReports(request) },
        { evaluate: async (_, stage) => stage === 'read' ? context : { ...context, ...changed } },
      );
      await expect(dashboard.read({})).rejects.toMatchObject({ status: 403 });
    }
  });

  it('scopes both fixture repository entry points to exact pairs', async () => {
    const scope = { kind: 'exact-dashboard', workspaceId: context.workspaceId, pairs: onePair } as const;
    const report = await fixture.readReports({ scope });
    const dashboard = await fixture.readDashboard({ scope });
    expect(report.divisions.map(row => row.id)).toEqual(['div-01']);
    expect(report.observations.length).toBeGreaterThan(0);
    expect(report.observations.every(row => row.divisionId === 'div-01')).toBe(true);
    expect(dashboard.observations.every(row => row.divisionId === 'div-01')).toBe(true);
    expect(report.sources).toEqual([]);
  });

  it('routes valid exact-dashboard scopes into the PostgreSQL read path and rejects empty pairs beforehand', async () => {
    const transaction = vi.fn(async () => { throw new Error('unexpected transaction'); });
    const postgres = new PostgresAnalyticsReads(transaction);
    const emptyScope = { kind: 'exact-dashboard', workspaceId: context.workspaceId, pairs: [] } as const;
    await expect(postgres.readReports({ scope: emptyScope })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    await expect(postgres.readDashboard({ scope: emptyScope })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(transaction).not.toHaveBeenCalled();

    const scope = { kind: 'exact-dashboard', workspaceId: context.workspaceId, pairs: onePair } as const;
    await expect(postgres.readReports({ scope })).rejects.toMatchObject({ status: 503, code: 'ANALYTICS_UNAVAILABLE' });
    await expect(postgres.readDashboard({ scope })).rejects.toMatchObject({ status: 503, code: 'ANALYTICS_UNAVAILABLE' });
    expect(transaction).toHaveBeenCalledTimes(2);
  });

  it('is disabled by default, including the provider', async () => {
    expect(syntheticDashboardEnabled({ NODE_ENV: 'test' })).toBe(false);
    const provider = new SyntheticDashboardAuthority({ NODE_ENV: 'test' });
    await expect(provider.evaluate(bearer('allow'), 'read')).rejects.toThrow('disabled');
  });

  it.each([
    ['production', { NODE_ENV: 'production' }],
    ['PostgreSQL', { ANALYTICS_DATA_SOURCE: 'postgres' }],
    ['database enabled', { ANALYTICS_DB_ENABLED: 'true' }],
    ['export enabled', { ANALYTICS_EXPORT_LOCAL: 'true' }],
  ] as const)('rejects enabling synthetic authorization in %s', (_, override) => {
    expect(() => syntheticDashboardEnabled({ ...enabled, ...override })).toThrow('isolated');
  });

  it('preserves independent fixture reporting outside protected mode', async () => {
    const report = await fixture.readReports({ scope: { kind: 'fixture-only' } });
    expect(report.observations).toHaveLength(33);
    expect(report.estates).toHaveLength(2);
    expect(report.divisions).toHaveLength(4);
  });
});
