import { createHmac, randomBytes } from 'node:crypto';
import type { ExactDashboardRepository } from './exact-dashboard.service.js';
import {
  assertExactFilters, assertUnchangedAuthorization, evaluateDashboardAuthority, type DashboardAuthority,
} from './exact-pair-authorization.js';
import { observationStatistics } from './overview-reports.js';
import { createReportContext } from './report-populations.js';
import { parseReportQuery, ReportError } from './report-query.js';

export class ExactObservationReportService {
  private readonly snapshotKey = randomBytes(32);

  constructor(private readonly repository: ExactDashboardRepository, private readonly authority: DashboardAuthority) {}

  async read(raw: Record<string, unknown>, credential?: string) {
    const authorize = (stage: 'read' | 'release') => evaluateDashboardAuthority(
      this.authority, credential, stage, workspace => this.repository.exactPairCatalogue(workspace),
    );
    const initial = await authorize('read');
    const { version, ...query } = parseReportQuery('observations', raw, { opaqueScopeIds: true });
    assertExactFilters(initial.pairs, query);

    const scope = { kind: 'exact-dashboard', workspaceId: initial.workspaceId, pairs: initial.pairs } as const;
    const dataset = await this.repository.readReports({ scope, selection: query });
    const context = createReportContext(dataset, scope, query);
    if (!context.meta.demo) throw new ReportError(503, 'ANALYTICS_UNAVAILABLE', 'The synthetic report is unavailable.');

    const filters = [
      query.estateId, query.divisionId, query.diseaseId, query.query?.toLowerCase() || undefined,
      query.period, context.meta.period.from, context.meta.period.to, query.granularity,
    ];
    const snapshotId = 'observation-' + createHmac('sha256', this.snapshotKey).update(JSON.stringify([
      'protected-observations', 'captured-at-desc/id-asc', initial.binding, context.meta.snapshotId, context.meta.asOf, dataset.cursorRevision, filters,
    ])).digest('base64url');
    if (version !== undefined && version !== snapshotId) {
      throw new ReportError(409, 'SNAPSHOT_EXPIRED', 'The requested Observation report snapshot is unavailable.');
    }

    const diseases = new Map(context.catalog.map(disease => [disease.id, disease]));
    const rows = context.captures.map(capture => {
      const division = context.divisionById.get(capture.divisionId);
      const estate = division && context.estateById.get(division.estateId);
      const suspected = capture.suspectedDiseaseId === null ? null : diseases.get(capture.suspectedDiseaseId);
      if (!estate || !division || suspected === undefined) {
        throw new ReportError(503, 'ANALYTICS_UNAVAILABLE', 'Observation reporting metadata is unavailable.');
      }
      return {
        id: capture.id, capturedAt: capture.capturedAt,
        estateId: estate.id, estateName: estate.name, divisionId: division.id, divisionName: division.name,
        status: capture.status, suspectedDisease: suspected && { id: suspected.id, name: suspected.name },
      };
    }).sort((a, b) => {
      if (a.capturedAt !== b.capturedAt) return a.capturedAt < b.capturedAt ? 1 : -1;
      return a.id < b.id ? -1 : a.id === b.id ? 0 : 1;
    });

    const { estates, ...report } = observationStatistics(context, query);
    const estateSummaries = estates.map(({ suspectedByDisease: _catalogue, ...estate }) => estate);
    assertUnchangedAuthorization(initial.binding, (await authorize('release')).binding);
    return { ...report, estates: estateSummaries, rows, meta: { ...report.meta, snapshotId } };
  }
}
