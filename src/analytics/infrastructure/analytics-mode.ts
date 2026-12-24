import type { AnalyticsScope } from '../application/analytics.repository.js';

export function analyticsMode(env: NodeJS.ProcessEnv): 'fixture' | 'postgres' {
  const mode = env.ANALYTICS_DATA_SOURCE ?? 'fixture';
  if (
    mode === 'fixture' &&
    (env.ANALYTICS_DB_ENABLED === undefined ||
      env.ANALYTICS_DB_ENABLED === 'false')
  )
    return mode;
  if (
    mode === 'postgres' &&
    env.ANALYTICS_DB_ENABLED === 'true' &&
    (env.NODE_ENV === 'development' || env.NODE_ENV === 'test')
  )
    return mode;
  throw new Error(
    'Invalid Analytics data source configuration. PostgreSQL requires explicit local database enablement in development or test.',
  );
}

export function localScope(
  mode: ReturnType<typeof analyticsMode>,
): AnalyticsScope {
  return mode === 'fixture'
    ? { kind: 'fixture-only' }
    : { kind: 'local-practice-postgres' };
}
