import { randomBytes } from 'node:crypto';
import type { ExportFormat } from '../application/estate-export.js';
import type { ExactDashboardRepository } from '../application/exact-dashboard.service.js';
import type { ExactEstateReportProjection } from '../application/exact-estate-report.service.js';
import { ExactEstateExportService, type ExactEstateExportPorts, type SyntheticEstateAuditRecord } from '../application/exact-estate-export.service.js';
import { ESTATE_EXPORT_PERMISSION, REPORT_READ_PERMISSION, type DashboardAuthority } from '../application/exact-pair-authorization.js';
import { ReportError } from '../application/report-query.js';
import { EffectiveDashboardRepository, PracticeDashboardEvidence } from './effective-dashboard.repository.js';
import { EstateArtifactRenderer } from './estate-artifact-renderer.js';
import { issueEstateProof, validateEstateProof } from './estate-view-proof.js';
import { FixtureAnalyticsRepository } from './fixture-analytics.repository.js';
import { SyntheticDashboardAuthority, syntheticDashboardEnabled } from './synthetic-dashboard-authority.js';

export function syntheticEstateExportEnabled(env: NodeJS.ProcessEnv): boolean {
  const flag = env.ANALYTICS_SYNTHETIC_EXACT_ESTATE_EXPORT;
  if (flag === undefined || flag === 'false') return false;
  if (flag !== 'true' || !syntheticDashboardEnabled(env) ||
      (env.ANALYTICS_POSTGRES_PROFILE !== undefined && env.ANALYTICS_POSTGRES_PROFILE !== 'baseline')) {
    throw new Error('Synthetic Estate export requires explicit isolated fixture mode.');
  }
  return true;
}

type AuditDecision = 'committed' | 'unavailable' | 'failed' | 'uncertain';

export class InMemoryExactEstateAudit {
  private readonly committed: SyntheticEstateAuditRecord[] = [];

  constructor(private readonly decision: () => AuditDecision = () => 'committed') {}

  async commit(record: SyntheticEstateAuditRecord): Promise<void> {
    if (this.committed.length >= 128) throw new ReportError(503, 'AUDIT_UNAVAILABLE', 'Export audit is unavailable.');
    const outcome = this.decision();
    if (outcome === 'uncertain') {
      throw new ReportError(503, 'AUDIT_COMMIT_UNCERTAIN', 'The audit outcome could not be confirmed.');
    }
    if (outcome !== 'committed') throw new ReportError(503, 'AUDIT_UNAVAILABLE', 'The audit could not be recorded.');
    const {
      actorId, workspaceId, exactPairs, format, snapshotId, generatedAt, correlationId,
      rowCount, artifactBytes, artifactSha256, event, view,
    } = record;
    this.committed.push(Object.freeze({
      actorId, workspaceId,
      exactPairs: Object.freeze(exactPairs.map(({ estateId, divisionId }) => Object.freeze({ estateId, divisionId }))),
      format, snapshotId, generatedAt, correlationId, rowCount, artifactBytes, artifactSha256, event,
      ...(view && { view: Object.freeze({ ...view, filters: Object.freeze({ ...view.filters }) }) }),
    }));
  }

  records(): readonly SyntheticEstateAuditRecord[] { return Object.freeze([...this.committed]); }
}

/** Unmounted composition root for approved internal verification only. No HTTP routes. */
export function createSyntheticEstateExport(env: NodeJS.ProcessEnv) {
  if (!syntheticEstateExportEnabled(env)) throw new Error('Synthetic Estate export is disabled.');
  return composeSyntheticEstateExport(
    new EffectiveDashboardRepository(new FixtureAnalyticsRepository(), new PracticeDashboardEvidence()),
    withSyntheticEstateExportClaims(new SyntheticDashboardAuthority(env)),
    () => syntheticEstateExportEnabled(env),
  );
}

export function withSyntheticEstateExportClaims(reports: DashboardAuthority): DashboardAuthority {
  return {
    async evaluate(credential, stage) {
      const scenario = credential === 'Bearer phase2h-allow' ? 'Bearer phase2c-allow'
        : credential === 'Bearer phase2h-multiple' ? 'Bearer phase2c-multiple'
        : credential === 'Bearer phase2h-other' ? 'Bearer phase2c-other' : undefined;
      if (!scenario) return reports.evaluate(credential, stage);
      const source = await reports.evaluate(scenario, stage);
      if (typeof source !== 'object' || source === null) return source;
      return { ...source, permissions: [REPORT_READ_PERMISSION, ESTATE_EXPORT_PERMISSION], syntheticExportEnabled: true };
    },
  };
}

export function composeSyntheticEstateExport(
  repository: ExactDashboardRepository, authority: DashboardAuthority, enabled: () => boolean,
  projection?: ExactEstateReportProjection,
  formats?: () => readonly ExportFormat[],
) {
  const key = randomBytes(32);
  const renderer = new EstateArtifactRenderer();
  const audit = new InMemoryExactEstateAudit();
  const ports: ExactEstateExportPorts = {
    issue: binding => issueEstateProof(key, binding),
    validate: (proof, binding) => validateEstateProof(key, proof, binding),
    render: (format, dataset) => renderer.render(format, dataset),
    commit: record => audit.commit(record),
  };
  return new ExactEstateExportService(repository, authority, ports, enabled, projection, formats);
}
