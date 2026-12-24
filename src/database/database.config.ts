import { readFileSync } from 'node:fs';
import { assertIsolatedPostgresRuntime, postgresVersionPolicy, type PostgresVersionPolicy } from './postgres-version-policy.mjs';

export interface DatabaseConfig {
  readonly host: string;
  readonly versionPolicy: PostgresVersionPolicy;
  readonly port: number;
  readonly database: string;
  readonly username: string;
  readonly password: string;
  readonly timeoutMs: number;
  readonly poolSize: number;
  readonly idleTimeoutMs: number;
  readonly ssl?: { readonly rejectUnauthorized: boolean };
}

export function validatePostgresOrm(env: NodeJS.ProcessEnv): void {
  const orm = env.ANALYTICS_POSTGRES_ORM;
  if (orm === undefined) return;
  if (
    orm !== 'drizzle' ||
    env.ANALYTICS_DATA_SOURCE !== 'postgres' ||
    env.ANALYTICS_DB_ENABLED !== 'true' ||
    (env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test')
  ) {
    throw new Error(
      'ANALYTICS_POSTGRES_ORM requires drizzle and explicit PostgreSQL mode in development or test.',
    );
  }
}

function integer(
  value: string | undefined,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined) return fallback;
  const result = Number(value);
  if (
    !/^\d+$/.test(value) ||
    !Number.isSafeInteger(result) ||
    result < min ||
    result > max
  ) {
    throw new Error(
      key + ' must be an integer between ' + min + ' and ' + max + '.',
    );
  }
  return result;
}

function readPassword(env: NodeJS.ProcessEnv): string {
  const { ANALYTICS_DB_PASSWORD: direct, ANALYTICS_DB_PASSWORD_FILE: file } =
    env;
  if ((direct === undefined) === (file === undefined)) {
    throw new Error(
      'Set exactly one of ANALYTICS_DB_PASSWORD or ANALYTICS_DB_PASSWORD_FILE.',
    );
  }
  let password = direct;
  if (file !== undefined) {
    try {
      password = readFileSync(file, 'utf8').replace(/\r?\n$/, '');
    } catch {
      throw new Error(
        'The Analytics database password file could not be read.',
      );
    }
  }
  if (
    !password ||
    !password.trim() ||
    password.includes('\0') ||
    /[\r\n]/.test(password)
  ) {
    throw new Error(
      'The Analytics database password must be nonempty and on one line.',
    );
  }
  return password;
}

export const reportingAuditMarker = 'tealeaf-phase256:002-export-events';
export const reportingAuditMarkerSql =
  "obj_description(to_regclass('analytics_reporting.export_events'), 'pg_class')";

export function reportingTarget(env: NodeJS.ProcessEnv) {
  if (env.ANALYTICS_EXPORT_LOCAL === undefined) return;
  if (env.ANALYTICS_EXPORT_LOCAL !== 'true' || env.ANALYTICS_DATA_SOURCE !== 'postgres' ||
      env.ANALYTICS_DB_ENABLED !== 'true' || !env.ANALYTICS_DB_PASSWORD_FILE ||
      env.ANALYTICS_DB_PASSWORD !== undefined ||
      (env.ANALYTICS_DB_HOST !== undefined && env.ANALYTICS_DB_HOST !== '127.0.0.1'))
    throw new Error('Invalid local reporting configuration.');
  if (env.NODE_ENV === 'development' && env.ANALYTICS_EXPORT_TRIAL === undefined &&
      env.PORT === '3100' && (env.ANALYTICS_DB_PORT ?? '5432') === '5432' &&
      (env.ANALYTICS_DB_NAME ?? 'tealeaf_analytics_practice') === 'tealeaf_analytics_practice' &&
      (env.ANALYTICS_DB_USER ?? 'tealeaf_analytics_runtime') === 'tealeaf_analytics_runtime')
    return {database:'tealeaf_analytics_practice',writer:'tealeaf_analytics_export_writer',port:5432} as const;
  if (env.NODE_ENV === 'test' && env.ANALYTICS_EXPORT_TRIAL === 'true' &&
      env.ANALYTICS_DB_NAME === 'tealeaf_p5_clone' && env.ANALYTICS_DB_USER === 'tealeaf_p5_reader') {
    const port=integer(env.ANALYTICS_DB_PORT,'ANALYTICS_DB_PORT',0,1024,65535);
    const http=integer(env.PORT,'PORT',0,1024,65535);
    if (port && http && port!==http && ![3000,3100,5184,5432].includes(port) && ![3000,3100,5184,5432].includes(http))
      return {database:'tealeaf_p5_clone',writer:'tealeaf_export_trial_writer',port} as const;
  }
  throw new Error('Local reporting target is not approved.');
}

export function readDatabaseConfig(
  env: NodeJS.ProcessEnv,
): DatabaseConfig | null {
  const versionPolicy = postgresVersionPolicy(env);
  assertIsolatedPostgresRuntime(versionPolicy, env);
  reportingTarget(env);
  const enabled = env.ANALYTICS_DB_ENABLED;
  if (enabled === undefined || enabled === 'false') return null;
  if (enabled !== 'true')
    throw new Error('ANALYTICS_DB_ENABLED must be true or false.');
  const envName = env.NODE_ENV;
  if (envName !== 'development' && envName !== 'test') {
    if (
      (envName !== 'production' && envName !== 'staging') ||
      env.ANALYTICS_DB_PRODUCTION_MODE !== 'true'
    ) {
      throw new Error(
        'Analytics database connections require development or test mode unless ANALYTICS_DB_PRODUCTION_MODE=true.',
      );
    }
    const prodHost = env.ANALYTICS_DB_HOST;
    if (
      !prodHost ||
      prodHost.length > 253 ||
      !/^[a-zA-Z0-9.-]+$/.test(prodHost) ||
      prodHost.startsWith('.') ||
      prodHost.endsWith('.') ||
      prodHost.includes('..')
    ) {
      throw new Error('ANALYTICS_DB_HOST must be a valid hostname or IP address.');
    }
    const prodDatabase = env.ANALYTICS_DB_NAME;
    if (!prodDatabase || !/^[a-zA-Z0-9_]{1,63}$/.test(prodDatabase)) {
      throw new Error('ANALYTICS_DB_NAME must be a valid PostgreSQL identifier.');
    }
    const prodUsername = env.ANALYTICS_DB_USER;
    if (
      !prodUsername ||
      !/^[a-zA-Z0-9_]{1,63}$/.test(prodUsername) ||
      prodUsername === 'postgres' ||
      prodUsername === 'admin' ||
      prodUsername.endsWith('_admin')
    ) {
      throw new Error(
        'ANALYTICS_DB_USER must be a valid non-administrative PostgreSQL role.',
      );
    }
    const tls = env.ANALYTICS_DB_TLS;
    if (tls !== 'require' && tls !== 'verify-full') {
      throw new Error(
        'ANALYTICS_DB_TLS must be require or verify-full in production or staging mode.',
      );
    }
    return {
      host: prodHost,
      versionPolicy,
      database: prodDatabase,
      username: prodUsername,
      port: integer(env.ANALYTICS_DB_PORT, 'ANALYTICS_DB_PORT', 5432, 1, 65535),
      timeoutMs: integer(
        env.ANALYTICS_DB_TIMEOUT_MS,
        'ANALYTICS_DB_TIMEOUT_MS',
        3000,
        100,
        30000,
      ),
      poolSize: integer(
        env.ANALYTICS_DB_POOL_SIZE,
        'ANALYTICS_DB_POOL_SIZE',
        4,
        1,
        10,
      ),
      idleTimeoutMs: integer(
        env.ANALYTICS_DB_IDLE_TIMEOUT_MS,
        'ANALYTICS_DB_IDLE_TIMEOUT_MS',
        10000,
        100,
        60000,
      ),
      ssl: { rejectUnauthorized: tls === 'verify-full' },
      password: readPassword(env),
    };
  }
  const host = env.ANALYTICS_DB_HOST ?? '127.0.0.1';
  if (host !== '127.0.0.1')
    throw new Error('ANALYTICS_DB_HOST must be 127.0.0.1.');
  if (env.ANALYTICS_EXPORT_TRIAL === 'true') {
    const port = integer(env.ANALYTICS_DB_PORT, 'ANALYTICS_DB_PORT', 0, 1024, 65535);
    if (!port || [3000,3100,5184,5432].includes(port) ||
        env.ANALYTICS_DB_NAME !== 'tealeaf_p5_clone' || env.ANALYTICS_DB_USER !== 'tealeaf_p5_reader' ||
        env.ANALYTICS_DB_PASSWORD !== undefined)
      throw new Error('Isolated export database configuration required.');
    return { host, versionPolicy, port, database: 'tealeaf_p5_clone', username: 'tealeaf_p5_reader',
      timeoutMs: 2500, poolSize: 3, idleTimeoutMs: 5000, password: readPassword(env) };
  }
  const database = env.ANALYTICS_DB_NAME ?? 'tealeaf_analytics_practice';
  if (database !== 'tealeaf_analytics_practice')
    throw new Error(
      'ANALYTICS_DB_NAME must select the dedicated practice database.',
    );
  const username = env.ANALYTICS_DB_USER ?? 'tealeaf_analytics_runtime';
  if (username !== 'tealeaf_analytics_runtime')
    throw new Error(
      'ANALYTICS_DB_USER must select the dedicated runtime role.',
    );
  return {
    host,
    versionPolicy,
    database,
    username,
    port: integer(env.ANALYTICS_DB_PORT, 'ANALYTICS_DB_PORT', 5432, 1, 65535),
    timeoutMs: integer(
      env.ANALYTICS_DB_TIMEOUT_MS,
      'ANALYTICS_DB_TIMEOUT_MS',
      3000,
      100,
      30000,
    ),
    poolSize: integer(
      env.ANALYTICS_DB_POOL_SIZE,
      'ANALYTICS_DB_POOL_SIZE',
      4,
      1,
      10,
    ),
    idleTimeoutMs: integer(
      env.ANALYTICS_DB_IDLE_TIMEOUT_MS,
      'ANALYTICS_DB_IDLE_TIMEOUT_MS',
      10000,
      100,
      60000,
    ),
    password: readPassword(env),
  };
}
