import { createHmac, randomBytes } from 'node:crypto';
import type { ExactEstateExportService } from './exact-estate-export.service.js';
import type { ExactDashboardRepository } from './exact-dashboard.service.js';
import {
  assertExactFilters, assertUnchangedAuthorization, evaluateDashboardAuthority, type DashboardAuthority,
} from './exact-pair-authorization.js';
import { estateOverview } from './overview-reports.js';
import { createReportContext } from './report-populations.js';
import { parseReportQuery, ReportError, type ReportQueryDto } from './report-query.js';

type EstateAuthority = Awaited<ReturnType<typeof evaluateDashboardAuthority>>;

export class ExactEstateReportProjection {
  private readonly snapshotKey = randomBytes(32);

  constructor(private readonly repository: ExactDashboardRepository) {}

  async read(initial: EstateAuthority, query: ReportQueryDto, version?: string) {
    assertExactFilters(initial.pairs, query);
    const scope = { kind: 'exact-dashboard', workspaceId: initial.workspaceId, pairs: initial.pairs } as const;
    // The client version is scoped to this report. The fixture repository owns its own snapshot identity.
    const dataset = await this.repository.readReports({ scope, selection: query });
    const context = createReportContext(dataset, scope, query);
    if (!context.meta.demo) throw new ReportError(503, 'ANALYTICS_UNAVAILABLE', 'The synthetic report is unavailable.');
    const snapshotId = 'estate-' + createHmac('sha256', this.snapshotKey)
      .update(JSON.stringify(['protected-estates', initial.reportBinding, context.meta.snapshotId, context.meta.asOf, dataset.cursorRevision]))
      .digest('base64url');
    if (version !== undefined && version !== snapshotId) {
      throw new ReportError(409, 'SNAPSHOT_EXPIRED', 'The requested Estate report snapshot is unavailable.');
    }
    const report = estateOverview(context, query);
    const rows = report.rows.map(row => ({
      ...row,
      suspectedByDisease: row.suspectedByDisease.filter(disease => disease.count > 0),
    }));
    return { context, report: { ...report, rows, meta: { ...report.meta, snapshotId } } };
  }
}

export class ExactEstateReportService {
  constructor(
    private readonly repository: ExactDashboardRepository,
    private readonly authority: DashboardAuthority,
    private readonly projection = new ExactEstateReportProjection(repository),
    private readonly exports?: ExactEstateExportService,
  ) {}

  async read(raw: Record<string, unknown>, credential?: string) {
    const authorize = (stage: 'read' | 'release') => evaluateDashboardAuthority(
      this.authority, credential, stage, workspace => this.repository.exactPairCatalogue(workspace),
    );
    const initial = await authorize('read');
    const { version, ...query } = parseReportQuery('estates', raw, { opaqueScopeIds: true });
    const view = await this.projection.read(initial, query, version);
    assertUnchangedAuthorization(initial.binding, (await authorize('release')).binding);
    const proofs = this.exports && await this.exports.issueForVisibleView(initial, query, view, credential);
    return {
      ...view.report,
      ...(proofs?.pdf && { viewToken: proofs.pdf }),
      ...(proofs?.xlsx && { xlsxViewToken: proofs.xlsx }),
    };
  }
}
