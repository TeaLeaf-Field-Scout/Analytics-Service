import { readDatabaseConfig } from './database.config.js';

const enabled = { NODE_ENV: 'test', ANALYTICS_DB_ENABLED: 'true' };
const configured = { ...enabled, ANALYTICS_DB_PASSWORD: 'test-password' };

describe('Analytics database configuration', () => {
  it('keeps fixture mode independent of absent or invalid database settings when disabled', () => {
    expect(
      readDatabaseConfig({ ANALYTICS_DB_HOST: 'remote.example' }),
    ).toBeNull();
    expect(
      readDatabaseConfig({ ...configured, ANALYTICS_DB_ENABLED: 'false' }),
    ).toBeNull();
    expect(() => readDatabaseConfig({ ANALYTICS_DB_ENABLED: 'yes' })).toThrow(
      'must be true or false',
    );
  });

  it('uses bounded local defaults with explicit enablement', () => {
    expect(readDatabaseConfig(configured)).toMatchObject({
      host: '127.0.0.1',
      port: 5432,
      username: 'tealeaf_analytics_runtime',
      database: 'tealeaf_analytics_practice',
      timeoutMs: 3000,
      poolSize: 4,
      idleTimeoutMs: 10000,
    });
  });

  it.each(['0', '65536', '10.5', '5432x'])(
    'rejects invalid port %s',
    (port) => {
      expect(() =>
        readDatabaseConfig({ ...configured, ANALYTICS_DB_PORT: port }),
      ).toThrow('ANALYTICS_DB_PORT');
    },
  );

  it.each([
    ['ANALYTICS_DB_HOST', 'remote.example'],
    ['ANALYTICS_DB_NAME', 'other_database'],
    ['ANALYTICS_DB_USER', 'tealeaf_analytics_admin'],
    ['ANALYTICS_DB_POOL_SIZE', '11'],
    ['ANALYTICS_DB_TIMEOUT_MS', '0'],
  ])('rejects unsafe %s', (key, value) => {
    expect(() => readDatabaseConfig({ ...configured, [key]: value })).toThrow(
      key,
    );
  });

  it('fails closed outside development or test and requires exactly one valid credential', () => {
    expect(() =>
      readDatabaseConfig({ ...configured, NODE_ENV: 'production' }),
    ).toThrow('development or test');
    expect(() => readDatabaseConfig(enabled)).toThrow('Set exactly one');
    expect(() =>
      readDatabaseConfig({
        ...configured,
        ANALYTICS_DB_PASSWORD_FILE: 'unused',
      }),
    ).toThrow('Set exactly one');
    expect(() =>
      readDatabaseConfig({ ...enabled, ANALYTICS_DB_PASSWORD: '\n' }),
    ).toThrow('nonempty');
    expect(() =>
      readDatabaseConfig({
        ...enabled,
        ANALYTICS_DB_PASSWORD_FILE: 'missing-test-secret-file',
      }),
    ).toThrow(/^The Analytics database password file could not be read\.$/);
  });

  it('supports validated production and staging configs with mandatory TLS and non-admin roles', () => {
    const prodEnv = {
      NODE_ENV: 'production',
      ANALYTICS_DB_ENABLED: 'true',
      ANALYTICS_DB_PRODUCTION_MODE: 'true',
      ANALYTICS_DB_HOST: 'analytics-db.internal',
      ANALYTICS_DB_NAME: 'tealeaf_analytics_prod',
      ANALYTICS_DB_USER: 'tealeaf_analytics_reader',
      ANALYTICS_DB_TLS: 'verify-full',
      ANALYTICS_DB_PASSWORD: 'prod-test-password',
    };
    expect(readDatabaseConfig(prodEnv)).toMatchObject({
      host: 'analytics-db.internal',
      port: 5432,
      database: 'tealeaf_analytics_prod',
      username: 'tealeaf_analytics_reader',
      ssl: { rejectUnauthorized: true },
    });
    expect(
      readDatabaseConfig({
        ...prodEnv,
        NODE_ENV: 'staging',
        ANALYTICS_DB_TLS: 'require',
      }),
    ).toMatchObject({
      ssl: { rejectUnauthorized: false },
    });
    expect(() =>
      readDatabaseConfig({ ...prodEnv, ANALYTICS_DB_TLS: 'disable' }),
    ).toThrow('ANALYTICS_DB_TLS');
    expect(() =>
      readDatabaseConfig({ ...prodEnv, ANALYTICS_DB_TLS: undefined }),
    ).toThrow('ANALYTICS_DB_TLS');
    expect(() =>
      readDatabaseConfig({ ...prodEnv, ANALYTICS_DB_USER: 'postgres' }),
    ).toThrow('ANALYTICS_DB_USER');
    expect(() =>
      readDatabaseConfig({ ...prodEnv, ANALYTICS_DB_USER: 'tealeaf_admin' }),
    ).toThrow('ANALYTICS_DB_USER');
    expect(() =>
      readDatabaseConfig({
        ...prodEnv,
        ANALYTICS_DB_PRODUCTION_MODE: undefined,
      }),
    ).toThrow('development or test');
  });
});
