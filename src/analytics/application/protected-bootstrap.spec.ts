const { create, listen, enableShutdownHooks, use } = vi.hoisted(() => ({
  create: vi.fn(), listen: vi.fn(), enableShutdownHooks: vi.fn(), use: vi.fn(),
}));
vi.mock('@nestjs/core', async importOriginal => ({
  ...await importOriginal<typeof import('@nestjs/core')>(),
  NestFactory: { create },
}));

describe('Protected bootstrap selection', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_DASHBOARD', 'true');
    vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_REPORTING', undefined);
    vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_ESTATE_EXPORT', undefined);
    vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_ESTATE_PDF', undefined);
    vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_ESTATE_XLSX', undefined);
    vi.stubEnv('ANALYTICS_POSTGRES_PROFILE', undefined);
    vi.stubEnv('ANALYTICS_DATA_SOURCE', 'fixture');
    vi.stubEnv('ANALYTICS_DB_ENABLED', 'false');
    vi.stubEnv('ANALYTICS_EXPORT_LOCAL', undefined);
    vi.stubEnv('ANALYTICS_EXPORT_TRIAL', undefined);
    vi.stubEnv('PORT', '3100');
    create.mockResolvedValue({ listen, enableShutdownHooks, use });
  });

  afterEach(() => vi.unstubAllEnvs());

  it('selects only the Dashboard module and binds the real bootstrap to loopback', async () => {
    const { ExactDashboardModule } = await import('../exact-dashboard.module.js');
    await import('../../main.js');
    expect(create).toHaveBeenCalledExactlyOnceWith(ExactDashboardModule);
    expect(listen).toHaveBeenCalledExactlyOnceWith('3100', '127.0.0.1');
  }, 15_000);

  it('defaults HTTP fallback port to 3100 when PORT is unset', async () => {
    vi.stubEnv('PORT', undefined);
    const { ExactDashboardModule } = await import('../exact-dashboard.module.js');
    await import('../../main.js');
    expect(create).toHaveBeenCalledExactlyOnceWith(ExactDashboardModule);
    expect(listen).toHaveBeenCalledExactlyOnceWith(3100, '127.0.0.1');
  }, 15_000);

  it('selects the cumulative module and binds it to loopback only', async () => {
    vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_DASHBOARD', 'false');
    vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_REPORTING', 'true');
    const { ExactReportingModule } = await import('../exact-reporting.module.js');
    await import('../../main.js');
    expect(create).toHaveBeenCalledExactlyOnceWith(ExactReportingModule);
    const [gate] = use.mock.calls[0];
    const next = vi.fn();
    const end = vi.fn();
    const res = { status: vi.fn(() => ({ end })) };
    for (const report of ['dashboard', 'estates', 'divisions', 'observations', 'diseases', 'suspected-vs-confirmed', 'bottlenecks', 'filters']) {
      gate({ method: 'GET', path: '/api/v1/analytics/' + report }, res, next);
    }
    expect(next).toHaveBeenCalledTimes(8);
    gate({ method: 'HEAD', path: '/api/v1/analytics/bottlenecks' }, res, next);
    gate({ method: 'POST', path: '/api/v1/analytics/estates/export' }, res, next);
    expect(next).toHaveBeenCalledTimes(8);
    expect(res.status.mock.calls).toEqual([[404], [404]]);
    expect(end).toHaveBeenCalledTimes(2);
    expect(listen).toHaveBeenCalledExactlyOnceWith('3100', '127.0.0.1');
  }, 15_000);

  it.each([
    ['NODE_ENV', 'production'], ['ANALYTICS_DATA_SOURCE', 'postgres'],
    ['ANALYTICS_DB_ENABLED', 'true'], ['ANALYTICS_POSTGRES_PROFILE', 'pg17-isolated'],
    ['ANALYTICS_EXPORT_TRIAL', 'true'], ['ANALYTICS_EXPORT_LOCAL', 'true'],
    ['ANALYTICS_SYNTHETIC_EXACT_DASHBOARD', 'true'], ['ANALYTICS_SYNTHETIC_EXACT_ESTATE_EXPORT', 'true'],
  ] as const)('rejects cumulative mode with incompatible %s before application creation', async (key, value) => {
    vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_DASHBOARD', 'false');
    vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_REPORTING', 'true');
    vi.stubEnv(key, value);
    await expect(import('../../main.js')).rejects.toThrow('isolated development/test fixture mode');
    expect(create).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
  });

  it('mounts the PDF controller only under the cumulative PDF opt-in on loopback', async () => {
    vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_DASHBOARD', undefined);
    vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_REPORTING', 'true');
    vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_ESTATE_PDF', 'true');
    const { ExactReportingModule } = await import('../exact-reporting.module.js');
    const { ExactEstateExportController } = await import('../presentation/exact-estate-pdf.controller.js');
    await import('../../main.js');
    expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      module: ExactReportingModule, controllers: [ExactEstateExportController],
    }));
    expect(listen).toHaveBeenCalledExactlyOnceWith('3100', '127.0.0.1');
  });

  it('rejects the PDF opt-in in Dashboard-only mode before creating an application', async () => {
    vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_ESTATE_PDF', 'true');
    await expect(import('../../main.js')).rejects.toThrow('requires isolated cumulative reporting mode');
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects XLSX without cumulative isolation and on PostgreSQL', async () => {
    vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_ESTATE_XLSX', 'true');
    await expect(import('../../main.js')).rejects.toThrow('requires isolated cumulative reporting mode');
    vi.resetModules();
    vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_DASHBOARD', undefined);
    vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_REPORTING', 'true');
    vi.stubEnv('ANALYTICS_DATA_SOURCE', 'postgres');
    await expect(import('../../main.js')).rejects.toThrow('isolated development/test fixture mode');
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects synthetic production bootstrap before creating an application', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    await expect(import('../../main.js')).rejects.toThrow('isolated development/test');
    expect(create).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
  });
});
