import { createHmac, randomBytes } from 'node:crypto';
import type { ExactDashboardRepository } from './exact-dashboard.service.js';
import {
  assertExactFilters, assertUnchangedAuthorization, evaluateDashboardAuthority, type DashboardAuthority,
} from './exact-pair-authorization.js';
import { reportingFilters } from './overview-reports.js';
import { createReportContext, populatedCatalogue } from './report-populations.js';
import { parseReportQuery, ReportError } from './report-query.js';

function byNameAndId(a: { name: string; id: string }, b: { name: string; id: string }) {
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

export class ExactFiltersReportService {
  private readonly snapshotKey = randomBytes(32);

  constructor(private readonly repository: ExactDashboardRepository, private readonly authority: DashboardAuthority) {}

  async read(raw: Record<string, unknown>, credential?: string) {
    const authorize = (stage: 'read' | 'release') => evaluateDashboardAuthority(
      this.authority, credential, stage, workspace => this.repository.exactPairCatalogue(workspace),
    );
    const initial = await authorize('read');
    const { version, ...query } = parseReportQuery('filters', raw, { opaqueScopeIds: true });
    assertExactFilters(initial.pairs, query);

    const scope = { kind: 'exact-dashboard', workspaceId: initial.workspaceId, pairs: initial.pairs } as const;
    const selection = { ...query, diseaseId: undefined };
    const dataset = await this.repository.readReports({ scope, selection });
    const population = createReportContext(dataset, scope, selection);
    if (!population.meta.demo) throw new ReportError(503, 'ANALYTICS_UNAVAILABLE', 'The synthetic filter metadata is unavailable.');
    const catalogue = populatedCatalogue(population);
    if (query.diseaseId && !catalogue.some(item => item.id === query.diseaseId)) {
      throw new ReportError(403, 'FORBIDDEN', 'The requested reporting scope is unavailable.');
    }

    const context = query.diseaseId ? createReportContext(dataset, scope, query) : population;
    const report = reportingFilters({
      ...context,
      allowedEstates: context.allowedEstates.map(({ id, name }) => ({ id, name })).sort(byNameAndId),
      allowedDivisions: context.allowedDivisions.map(({ id, estateId, name }) => ({ id, estateId, name })).sort(byNameAndId),
      divisions: context.divisions.map(({ id, estateId, name }) => ({ id, estateId, name })),
      catalog: catalogue.map(({ id, name }) => ({ id, name })).sort(byNameAndId),
    }, query);
    const snapshotId = 'filters-' + createHmac('sha256', this.snapshotKey).update(JSON.stringify([
      'protected-filters', initial.binding, dataset.cursorRevision, { ...report,
        applied: { ...report.applied, query: report.applied.query.toLowerCase() },
      },
    ])).digest('base64url');
    if (version !== undefined && version !== snapshotId) {
      throw new ReportError(409, 'SNAPSHOT_EXPIRED', 'The requested Filters snapshot is unavailable.');
    }
    assertUnchangedAuthorization(initial.binding, (await authorize('release')).binding);
    return { ...report, meta: { ...report.meta, snapshotId } };
  }
}
