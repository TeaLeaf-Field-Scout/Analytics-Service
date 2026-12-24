import { createHmac, randomBytes } from 'node:crypto';
import type { ExactDashboardRepository } from './exact-dashboard.service.js';
import {
  assertExactFilters, assertUnchangedAuthorization, evaluateDashboardAuthority, type DashboardAuthority,
} from './exact-pair-authorization.js';
import { diseaseDistribution } from './overview-reports.js';
import { createReportContext, populatedCatalogue } from './report-populations.js';
import { parseReportQuery, ReportError } from './report-query.js';

export class ExactDiseaseReportService {
  private readonly snapshotKey = randomBytes(32);

  constructor(private readonly repository: ExactDashboardRepository, private readonly authority: DashboardAuthority) {}

  async read(raw: Record<string, unknown>, credential?: string) {
    const authorize = (stage: 'read' | 'release') => evaluateDashboardAuthority(
      this.authority, credential, stage, workspace => this.repository.exactPairCatalogue(workspace),
    );
    const initial = await authorize('read');
    const { version, ...query } = parseReportQuery('diseases', raw, { opaqueScopeIds: true });
    assertExactFilters(initial.pairs, query);

    const scope = { kind: 'exact-dashboard', workspaceId: initial.workspaceId, pairs: initial.pairs } as const;
    const populationQuery = { ...query, diseaseId: undefined };
    const dataset = await this.repository.readReports({ scope, selection: populationQuery });
    const unfiltered = createReportContext(dataset, scope, populationQuery);
    if (!unfiltered.meta.demo) throw new ReportError(503, 'ANALYTICS_UNAVAILABLE', 'The synthetic report is unavailable.');

    const filters = [
      query.estateId, query.divisionId, query.diseaseId, query.query?.toLowerCase() || undefined,
      query.period, unfiltered.meta.period.from, unfiltered.meta.period.to,
    ];
    const snapshotId = 'disease-' + createHmac('sha256', this.snapshotKey).update(JSON.stringify([
      'protected-diseases', initial.binding, unfiltered.meta.snapshotId, unfiltered.meta.asOf, dataset.cursorRevision, filters,
    ])).digest('base64url');
    if (version !== undefined && version !== snapshotId) {
      throw new ReportError(409, 'SNAPSHOT_EXPIRED', 'The requested Disease report snapshot is unavailable.');
    }

    // A global fixture catalogue entry alone cannot authorize a category or filter.
    const visibleCatalogue = populatedCatalogue(unfiltered);
    if (query.diseaseId && !visibleCatalogue.some(item => item.id === query.diseaseId)) {
      throw new ReportError(403, 'FORBIDDEN', 'The requested reporting scope is unavailable.');
    }
    const context = query.diseaseId ? createReportContext(dataset, scope, query) : unfiltered;
    const report = diseaseDistribution({
      ...context, catalog: query.diseaseId ? visibleCatalogue.filter(item => item.id === query.diseaseId) : visibleCatalogue,
    });
    assertUnchangedAuthorization(initial.binding, (await authorize('release')).binding);
    return { ...report, meta: { ...report.meta, snapshotId } };
  }
}

