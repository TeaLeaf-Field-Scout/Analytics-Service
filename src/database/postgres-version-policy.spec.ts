import pg from 'pg';
import {
  acceptsPostgresVersion,
  assertIsolatedPostgresRuntime,
  expectedCatalogFingerprint,
  postgresVersionPolicy,
} from './postgres-version-policy.mjs';
import { DrizzleConnection } from './drizzle.connection.js';

// Synthetic patch number for contract tests. No runtime patch has been approved.
const env = {
  NODE_ENV: 'test', ANALYTICS_POSTGRES_PROFILE: 'pg17-isolated',
  ANALYTICS_POSTGRES_17_VERSION_NUM: '170123', ANALYTICS_DATA_SOURCE: 'postgres',
  ANALYTICS_DB_ENABLED: 'true', ANALYTICS_DB_PORT: '15436',
  ANALYTICS_DB_PASSWORD_FILE: 'synthetic-reference',
};
const baselineSha = 'a'.repeat(64);
const reviewedSha = 'b'.repeat(64);

describe('PostgreSQL compatibility policy', () => {
  it('preserves the exact 18.7 baseline with no default access to PostgreSQL 17', () => {
    const policy = postgresVersionPolicy({});
    expect(acceptsPostgresVersion(policy, 180007)).toBe(true);
    expect(acceptsPostgresVersion(policy, '180007')).toBe(true);
    expect(acceptsPostgresVersion(policy, 180008)).toBe(false);
    expect(acceptsPostgresVersion(policy, 170123)).toBe(false);
    expect(expectedCatalogFingerprint(policy, baselineSha, reviewedSha)).toBe(baselineSha);
  });

  it('selects the pinned 17 version and independent catalog fingerprint in isolated mode', () => {
    const policy = postgresVersionPolicy(env);
    expect(acceptsPostgresVersion(policy, '170123')).toBe(true);
    expect(acceptsPostgresVersion(policy, 170124)).toBe(false);
    expect(acceptsPostgresVersion(policy, 180007)).toBe(false);
    expect(acceptsPostgresVersion(policy, 160009)).toBe(false);
    expect(expectedCatalogFingerprint(policy, baselineSha, reviewedSha)).toBe(reviewedSha);
    expect(() => expectedCatalogFingerprint(policy, baselineSha, undefined)).toThrow('independently reviewed');
    expect(() => expectedCatalogFingerprint(policy, baselineSha, 'bad digest')).toThrow('independently reviewed');
  });

  it.each([undefined, null, '', '170123.0', ' 170123', '0170123', '17.1', 170123.1, NaN, {}])(
    'rejects malformed or missing reported version %s', value => {
      expect(acceptsPostgresVersion(postgresVersionPolicy(env), value)).toBe(false);
    },
  );

  it.each([
    { NODE_ENV: 'production' },
    { NODE_ENV: 'development' },
    { ANALYTICS_POSTGRES_17_VERSION_NUM: undefined },
    { ANALYTICS_POSTGRES_17_VERSION_NUM: '180007' },
    { ANALYTICS_POSTGRES_PROFILE: 'baseline' },
    { ANALYTICS_POSTGRES_PROFILE: 'unsupported' },
  ])('rejects invalid policy configuration %j', override => {
    expect(() => postgresVersionPolicy({ ...env, ...override })).toThrow();
  });

  it.each([
    { ANALYTICS_DB_PORT: undefined },
    { ANALYTICS_DB_PORT: '5432' },
    { ANALYTICS_DB_HOST: 'remote.example' },
    { ANALYTICS_DB_PASSWORD_FILE: undefined },
    { ANALYTICS_DB_PASSWORD: 'synthetic-direct' },
    { ANALYTICS_DATA_SOURCE: 'fixture' },
  ])('requires the existing isolated connection boundary with %j', override => {
    expect(() => assertIsolatedPostgresRuntime(postgresVersionPolicy(env), { ...env, ...override })).toThrow();
  });
});

describe('PostgreSQL 17 independent reader startup, mocked', () => {
  const config = {
    host: '127.0.0.1' as const,
    port: 15436,
    database: 'tealeaf_analytics_practice' as const,
    username: 'tealeaf_analytics_runtime' as const,
    password: 'synthetic',
    timeoutMs: 100, poolSize: 1, idleTimeoutMs: 100,
    versionPolicy: postgresVersionPolicy(env),
  };
  const status = {
    database: config.database, username: config.username, readOnly: 'on',
    version: '170123', elevated: false, marker: null, auditMarker: null,
  };

  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  function mockPool(rows: unknown[]) {
    vi.stubEnv('ANALYTICS_EXPORT_LOCAL', undefined);
    const query = vi.spyOn(pg.Pool.prototype, 'query').mockImplementation(async () => ({ rows }));
    const close = vi.spyOn(pg.Pool.prototype, 'end').mockImplementation(async () => undefined);
    return { query, close };
  }

  it('checks server_version_num and role identity before admitting the pinned reader', async () => {
    const { query, close } = mockPool([status]);
    const reader = new DrizzleConnection(config);
    await reader.onModuleInit();
    expect(query).toHaveBeenCalledWith(expect.stringContaining("current_setting('server_version_num')"));
    expect(query).toHaveBeenCalledWith(expect.stringContaining('pg_auth_members'));
    await reader.onModuleDestroy();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each([
    { version: undefined }, { version: '180007' }, { version: '170124' },
    { elevated: true }, { elevated: undefined }, { readOnly: 'off' },
    { username: 'wrong-reader' }, { database: 'wrong-database' },
  ])('fails closed on incompatible identity, version or role result %j', async override => {
    const { close } = mockPool([{ ...status, ...override }]);
    const reader = new DrizzleConnection(config);
    await expect(reader.onModuleInit()).rejects.toThrow('Could not initialize');
    await expect(reader.readOnly(async () => 1)).rejects.toThrow('not initialized');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('fails closed on missing catalog row or a failed startup query', async () => {
    const { query, close } = mockPool([]);
    const reader = new DrizzleConnection(config);
    await expect(reader.onModuleInit()).rejects.toThrow('Could not initialize');
    query.mockImplementationOnce(async () => { throw new Error('private failure'); });
    await expect(reader.onModuleInit()).rejects.toThrow('Could not initialize');
    expect(close).toHaveBeenCalledTimes(2);
  });
});
