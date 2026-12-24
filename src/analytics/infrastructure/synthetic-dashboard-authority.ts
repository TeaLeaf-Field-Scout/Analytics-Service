import {
  ESTATE_EXPORT_PERMISSION,
  REPORT_READ_PERMISSION,
  type DashboardAuthority,
} from '../application/exact-pair-authorization.js';

export function syntheticDashboardEnabled(env: NodeJS.ProcessEnv): boolean {
  const flag = env.ANALYTICS_SYNTHETIC_EXACT_DASHBOARD;
  if (flag === undefined || flag === 'false') return false;
  if (
    flag !== 'true' || (env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test') ||
    (env.ANALYTICS_DATA_SOURCE !== undefined && env.ANALYTICS_DATA_SOURCE !== 'fixture') ||
    (env.ANALYTICS_DB_ENABLED !== undefined && env.ANALYTICS_DB_ENABLED !== 'false') ||
    env.ANALYTICS_EXPORT_LOCAL !== undefined ||
    (env.ANALYTICS_EXPORT_TRIAL !== undefined && env.ANALYTICS_EXPORT_TRIAL !== 'false')
  ) throw new Error('Synthetic exact Dashboard requires isolated development/test fixture mode.');
  return true;
}

const valid = {
  kind: 'synthetic-session',
  actorId: 'synthetic-actor-one',
  workspaceId: 'synthetic-workspace-one',
  sessionId: 'synthetic-session-one',
  revision: 'synthetic-revision-one',
  expiresAt: Number.MAX_SAFE_INTEGER,
  revoked: false,
  syntheticReportEnabled: true,
  permissions: [REPORT_READ_PERMISSION],
  pairs: [{ estateId: 'est-01', divisionId: 'div-01' }],
} as const;

// These public scenario labels represent test cases, never real credentials or grants.
export class SyntheticDashboardAuthority implements DashboardAuthority {
  constructor(
    private readonly environment: NodeJS.ProcessEnv = process.env,
    private readonly enabled = syntheticDashboardEnabled,
  ) {}

  async evaluate(credential: string | undefined, stage: 'read' | 'release'): Promise<unknown> {
    if (!this.enabled(this.environment)) throw new Error('Synthetic provider is disabled.');
    switch (credential) {
      case 'Bearer phase2c-allow': return valid;
      case 'Bearer phase2c-multiple':
        return { ...valid, pairs: [...valid.pairs, { estateId: 'est-02', divisionId: 'div-03' }] };
      case 'Bearer phase2c-other':
        return {
          ...valid, actorId: 'synthetic-actor-two', workspaceId: 'synthetic-workspace-two',
          sessionId: 'synthetic-session-two', pairs: [{ estateId: 'est-02', divisionId: 'div-03' }],
        };
      case 'Bearer phase2c-denied': return { ...valid, permissions: [] };
      case 'Bearer phase2c-export-only': return { ...valid, permissions: [ESTATE_EXPORT_PERMISSION] };
      case 'Bearer phase2c-disabled': return { ...valid, syntheticReportEnabled: false };
      case 'Bearer phase2c-empty': return { ...valid, pairs: [] };
      case 'Bearer phase2c-expired': return { ...valid, expiresAt: 0 };
      case 'Bearer phase2c-revoked': return { ...valid, revoked: true };
      case 'Bearer phase2c-malformed': return { kind: 'synthetic-session', pairs: null };
      case 'Bearer phase2c-unavailable': throw new Error('Synthetic authority unavailable.');
      case 'Bearer phase2c-changed':
        return stage === 'read' ? valid : { ...valid, revision: 'synthetic-revision-two' };
      case 'Bearer phase2c-release-unavailable':
        if (stage === 'read') return valid;
        throw new Error('Synthetic authority unavailable before release.');
      default: return { kind: 'invalid-session' };
    }
  }
}
