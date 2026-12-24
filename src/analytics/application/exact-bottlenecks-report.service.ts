import { createHmac, randomBytes } from 'node:crypto';
import type { ReviewEvent } from './analytics.repository.js';
import { protectedBottleneckReport } from './detail-reports.js';
import type { ExactDashboardRepository } from './exact-dashboard.service.js';
import {
  assertExactFilters, assertUnchangedAuthorization, evaluateDashboardAuthority, validateExactPairs, type DashboardAuthority,
} from './exact-pair-authorization.js';
import { createReportContext, type ReportContext } from './report-populations.js';
import { parseReportQuery, ReportError } from './report-query.js';

export class ExactBottlenecksReportService {
  private readonly snapshotKey = randomBytes(32);

  constructor(private readonly repository: ExactDashboardRepository, private readonly authority: DashboardAuthority) {}

  async read(raw: Record<string, unknown>, credential?: string) {
    const authorize = (stage: 'read' | 'release') => evaluateDashboardAuthority(
      this.authority, credential, stage, workspace => this.repository.exactPairCatalogue(workspace),
    );
    const initial = await authorize('read');
    const { version, ...query } = parseReportQuery('bottlenecks', raw, { opaqueScopeIds: true });
    assertExactFilters(initial.pairs, query);

    const scope = { kind: 'exact-dashboard', workspaceId: initial.workspaceId, pairs: initial.pairs } as const;
    const selection = { ...query, diseaseId: undefined };
    const dataset = await this.repository.readReports({ scope, selection });
    const divisionIds = new Set(validateExactPairs(initial.pairs, dataset).map(pair => pair.divisionId));
    const observationIds = new Set(dataset.observations.filter(row => divisionIds.has(row.divisionId)).map(row => row.id));
    const reviewHistory = dataset.reviewHistory.filter(event => observationIds.has(event.observationId));
    const scopedDataset = { ...dataset, reviewHistory };
    const population = createReportContext(scopedDataset, scope, selection);
    if (!population.meta.demo) throw new ReportError(503, 'ANALYTICS_UNAVAILABLE', 'The synthetic report is unavailable.');

    const filters = [
      query.estateId, query.divisionId, query.diseaseId, query.query?.toLowerCase() || undefined,
      query.period, population.meta.period.from, population.meta.period.to, query.limit,
    ];
    const snapshotId = 'bottlenecks-' + createHmac('sha256', this.snapshotKey).update(JSON.stringify([
      'protected-bottlenecks', initial.binding, population.meta.snapshotId, population.meta.asOf, dataset.cursorRevision, filters,
    ])).digest('base64url');
    if (version !== undefined && version !== snapshotId) {
      throw new ReportError(409, 'SNAPSHOT_EXPIRED', 'The requested Bottlenecks snapshot is unavailable.');
    }
    if (query.diseaseId && (!population.catalog.some(disease => disease.id === query.diseaseId) ||
        !population.captures.some(row => row.suspectedDiseaseId === query.diseaseId))) {
      throw new ReportError(403, 'FORBIDDEN', 'The requested reporting scope is unavailable.');
    }

    const context = query.diseaseId ? createReportContext(scopedDataset, scope, query) : population;
    assertConsistentReviewHistory(context, reviewHistory);
    const report = protectedBottleneckReport(context, query, snapshotId);
    assertUnchangedAuthorization(initial.binding, (await authorize('release')).binding);
    return { ...report, meta: { ...report.meta, snapshotId } };
  }
}

function assertConsistentReviewHistory(context: ReportContext, history: readonly ReviewEvent[]) {
  const selected = new Set(context.captures.map(row => row.id));
  const events = new Map<string, ReviewEvent>();
  for (const event of history) {
    if (!selected.has(event.observationId) || event.effectiveOn > context.referenceDay) continue;
    const key = JSON.stringify([event.observationId, event.effectiveOn, event.sequence]);
    const previous = events.get(key);
    if (previous && (previous.status !== event.status || previous.correctionApprovalPending !== event.correctionApprovalPending)) {
      throw new ReportError(503, 'ANALYTICS_UNAVAILABLE', 'Review state is unavailable.');
    }
    events.set(key, event);
  }
}
