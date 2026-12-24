export type PostgresVersionPolicy = Readonly<{
  profile: 'baseline' | 'pg17-isolated';
  serverVersionNumber: number;
}>;

const baseline: PostgresVersionPolicy = Object.freeze({
  profile: 'baseline',
  serverVersionNumber: 180007,
});

function versionNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  if (!/^[1-9][0-9]{5}$/.test(String(value))) return undefined;
  return Number(value);
}

export function postgresVersionPolicy(env: NodeJS.ProcessEnv): PostgresVersionPolicy {
  const profile = env.ANALYTICS_POSTGRES_PROFILE;
  if (profile === undefined || profile === 'baseline') {
    if (env.ANALYTICS_POSTGRES_17_VERSION_NUM !== undefined) {
      throw new Error('A PostgreSQL 17 version pin requires the isolated profile.');
    }
    return baseline;
  }
  const version = versionNumber(env.ANALYTICS_POSTGRES_17_VERSION_NUM);
  if (profile !== 'pg17-isolated' || env.NODE_ENV !== 'test' ||
      version === undefined || Math.floor(version / 10000) !== 17) {
    throw new Error('PostgreSQL 17 requires isolated test mode and an exact server version pin.');
  }
  return Object.freeze({ profile, serverVersionNumber: version });
}

export function acceptsPostgresVersion(policy: PostgresVersionPolicy, value: unknown): boolean {
  return versionNumber(value) === policy.serverVersionNumber;
}

export function assertIsolatedPostgresRuntime(
  policy: PostgresVersionPolicy,
  env: NodeJS.ProcessEnv,
): void {
  if (policy.profile !== 'pg17-isolated') return;
  const raw = env.ANALYTICS_DB_PORT;
  const port = Number(raw);
  if (
    env.NODE_ENV !== 'test' ||
    env.ANALYTICS_DATA_SOURCE !== 'postgres' || env.ANALYTICS_DB_ENABLED !== 'true' ||
    (env.ANALYTICS_DB_HOST !== undefined && env.ANALYTICS_DB_HOST !== '127.0.0.1') ||
    !raw || !/^\d{4,5}$/.test(raw) || port < 1024 || port > 65535 ||
    [3000, 3100, 5184, 5432].includes(port) ||
    !env.ANALYTICS_DB_PASSWORD_FILE || env.ANALYTICS_DB_PASSWORD !== undefined
  ) throw new Error('PostgreSQL 17 requires explicit isolated loopback and file-based reader configuration.');
}

export function expectedCatalogFingerprint(
  policy: PostgresVersionPolicy,
  baselineFingerprint: string,
  approvedPg17Fingerprint: string | undefined,
): string {
  if (policy.profile === 'baseline') return baselineFingerprint;
  if (!approvedPg17Fingerprint || !/^[a-f0-9]{64}$/.test(approvedPg17Fingerprint)) {
    throw new Error('PostgreSQL 17 migration verification requires an independently reviewed catalog SHA-256.');
  }
  return approvedPg17Fingerprint;
}
