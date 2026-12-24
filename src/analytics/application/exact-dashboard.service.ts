import { createHmac, randomBytes } from 'node:crypto';
import type { AnalyticsRepository } from './analytics.repository.js';
import {
  assertExactFilters,
  assertUnchangedAuthorization,
  evaluateDashboardAuthority,
  type DashboardAuthority,
  type PairCatalogue,
} from './exact-pair-authorization.js';
import { dashboardReport } from './overview-reports.js';
import { createReportContext } from './report-populations.js';
import { parseReportQuery, ReportError } from './report-query.js';

export interface ExactDashboardRepository extends Pick<AnalyticsRepository, 'readReports'> {
  exactPairCatalogue(workspaceId: string): PairCatalogue;
}

export class ExactDashboardService {
  private readonly snapshotKey = randomBytes(32);

  constructor(
    private readonly repository: ExactDashboardRepository,
    private readonly authority: DashboardAuthority,
  ) {}

  async read(raw: Record<string, unknown>, credential?: string) {
    const initial = await evaluateDashboardAuthority(
      this.authority, credential, 'read', workspaceId => this.repository.exactPairCatalogue(workspaceId),
    );
    const { version, ...query } = parseReportQuery('dashboard', raw, { opaqueScopeIds: true });
    assertExactFilters(initial.pairs, query);
    const scope = { kind: 'exact-dashboard', workspaceId: initial.workspaceId, pairs: initial.pairs } as const;
    const dataset = await this.repository.readReports({ scope, selection: query });
    const context = createReportContext(dataset, scope, query);
    if (!context.meta.demo) throw new ReportError(503, 'ANALYTICS_UNAVAILABLE', 'The synthetic report is unavailable.');
    const snapshotId = 'dashboard-' + createHmac('sha256', this.snapshotKey).update(JSON.stringify([
      'protected-dashboard', initial.reportBinding, context.meta.snapshotId, context.meta.asOf, dataset.cursorRevision,
    ])).digest('base64url');
    if (version !== undefined && version !== snapshotId) {
      throw new ReportError(409, 'SNAPSHOT_EXPIRED', 'The requested Dashboard snapshot is unavailable.');
    }
    const report = dashboardReport(context, query);
    const suspectedByDisease = report.suspectedByDisease.filter(disease => disease.count > 0);
    const estateSummaries = report.estateSummaries.map(row => ({
      ...row, suspectedByDisease: row.suspectedByDisease.filter(disease => disease.count > 0),
    }));
    const current = await evaluateDashboardAuthority(
      this.authority, credential, 'release', workspaceId => this.repository.exactPairCatalogue(workspaceId),
    );
    assertUnchangedAuthorization(initial.binding, current.binding);
    return { ...report, meta: { ...report.meta, snapshotId }, suspectedByDisease, estateSummaries };
  }
}
