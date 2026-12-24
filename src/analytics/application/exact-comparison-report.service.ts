import { createHmac, randomBytes } from 'node:crypto';
import { comparisonReport } from './detail-reports.js';
import type { ExactDashboardRepository } from './exact-dashboard.service.js';
import {
  assertExactFilters, assertUnchangedAuthorization, evaluateDashboardAuthority, type DashboardAuthority,
} from './exact-pair-authorization.js';
import { createReportContext, populatedCatalogue } from './report-populations.js';
import { parseReportQuery, ReportError } from './report-query.js';

export class ExactComparisonReportService {
  private readonly snapshotKey = randomBytes(32);

  constructor(private readonly repository: ExactDashboardRepository, private readonly authority: DashboardAuthority) {}

  async read(raw: Record<string, unknown>, credential?: string) {
    const authorize = (stage: 'read' | 'release') => evaluateDashboardAuthority(
      this.authority, credential, stage, workspace => this.repository.exactPairCatalogue(workspace),
    );
    const initial = await authorize('read');
    const { version, ...query } = parseReportQuery('suspected-vs-confirmed', raw, { opaqueScopeIds: true });
    assertExactFilters(initial.pairs, query);

    const scope = { kind: 'exact-dashboard', workspaceId: initial.workspaceId, pairs: initial.pairs } as const;
    const populationQuery = { ...query, diseaseId: undefined };
    const dataset = await this.repository.readReports({ scope, selection: populationQuery });
    const population = createReportContext(dataset, scope, populationQuery);
    if (!population.meta.demo) throw new ReportError(503, 'ANALYTICS_UNAVAILABLE', 'The synthetic report is unavailable.');

    const filters = [
      query.estateId, query.divisionId, query.diseaseId, query.query?.toLowerCase() || undefined,
      query.period, population.meta.period.from, population.meta.period.to, query.granularity, query.limit,
    ];
    const snapshotId = 'comparison-' + createHmac('sha256', this.snapshotKey).update(JSON.stringify([
      'protected-suspected-vs-confirmed', initial.binding, population.meta.snapshotId,
      population.meta.asOf, dataset.cursorRevision, filters,
    ])).digest('base64url');
    if (version !== undefined && version !== snapshotId) {
      throw new ReportError(409, 'SNAPSHOT_EXPIRED', 'The requested comparison snapshot is unavailable.');
    }

    const visibleCatalogue = populatedCatalogue(population);
    if (query.diseaseId && !visibleCatalogue.some(disease => disease.id === query.diseaseId)) {
      throw new ReportError(403, 'FORBIDDEN', 'The requested reporting scope is unavailable.');
    }
    const context = query.diseaseId ? createReportContext(dataset, scope, query) : population;
    const catalogue = query.diseaseId ? visibleCatalogue.filter(disease => disease.id === query.diseaseId) : visibleCatalogue;
    const report = comparisonReport({
      ...context,
      catalog: catalogue.map(({ id, name }) => ({ id, name })),
    }, query, snapshotId);
    const diagnoses = {
      ...report.diagnoses,
      rows: report.diagnoses.rows.map(({ disease: { id, name }, ...row }) => ({ ...row, disease: { id, name } })),
    };
    assertUnchangedAuthorization(initial.binding, (await authorize('release')).binding);
    return { ...report, diagnoses, meta: { ...report.meta, snapshotId } };
  }
}
