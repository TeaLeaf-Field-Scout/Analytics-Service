import { createHmac, randomBytes } from 'node:crypto';
import type { ExactDashboardRepository } from './exact-dashboard.service.js';
import {
  assertExactFilters, assertUnchangedAuthorization, evaluateDashboardAuthority, type DashboardAuthority,
} from './exact-pair-authorization.js';
import { divisionOverview } from './overview-reports.js';
import { createReportContext } from './report-populations.js';
import { parseReportQuery, ReportError } from './report-query.js';

export class ExactDivisionReportService {
  private readonly snapshotKey = randomBytes(32);

  constructor(private readonly repository: ExactDashboardRepository, private readonly authority: DashboardAuthority) {}

  async read(raw: Record<string, unknown>, credential?: string) {
    const authorize = (stage: 'read' | 'release') => evaluateDashboardAuthority(
      this.authority, credential, stage, workspace => this.repository.exactPairCatalogue(workspace),
    );
    const initial = await authorize('read');
    const { version, ...query } = parseReportQuery('divisions', raw, { opaqueScopeIds: true });
    assertExactFilters(initial.pairs, query);

    const scope = { kind: 'exact-dashboard', workspaceId: initial.workspaceId, pairs: initial.pairs } as const;
    const dataset = await this.repository.readReports({ scope, selection: query });
    const context = createReportContext(dataset, scope, query);
    if (!context.meta.demo) throw new ReportError(503, 'ANALYTICS_UNAVAILABLE', 'The synthetic report is unavailable.');

    const filters = [
      query.estateId, query.divisionId, query.diseaseId, query.query?.toLowerCase() || undefined,
      query.period, context.meta.period.from, context.meta.period.to, query.sort, query.direction,
    ];
    // The signed version identifies the current authorized view, not a historical copy of its rows.
    const snapshotId = 'division-' + createHmac('sha256', this.snapshotKey).update(JSON.stringify([
      'protected-divisions', initial.binding, context.meta.snapshotId, context.meta.asOf, dataset.cursorRevision, filters,
    ])).digest('base64url');
    if (version !== undefined && version !== snapshotId) {
      throw new ReportError(409, 'SNAPSHOT_EXPIRED', 'The requested Division report snapshot is unavailable.');
    }

    const report = divisionOverview(context, query);
    assertUnchangedAuthorization(initial.binding, (await authorize('release')).binding);
    return { ...report, meta: { ...report.meta, snapshotId } };
  }
}
