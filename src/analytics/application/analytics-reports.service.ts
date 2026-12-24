import type {
  AnalyticsRepository,
  AnalyticsScope,
} from './analytics.repository.js';
import { createReportContext } from './report-populations.js';
import { parseReportQuery } from './report-query.js';
import { assertLocalPostgresScope } from './local-scope.js';
import type { Report } from './report-query.js';
import {
  dashboardReport,
  estateOverview,
  divisionOverview,
  observationStatistics,
  diseaseDistribution,
  reportingFilters,
} from './overview-reports.js';
import {
  comparisonReport,
  bottleneckReport,
  freshnessReport,
} from './detail-reports.js';

export type AnalyticsReportResponseDto =
  | ReturnType<typeof dashboardReport>
  | ReturnType<typeof estateOverview>
  | ReturnType<typeof divisionOverview>
  | ReturnType<typeof observationStatistics>
  | ReturnType<typeof diseaseDistribution>
  | ReturnType<typeof reportingFilters>
  | ReturnType<typeof comparisonReport>
  | ReturnType<typeof bottleneckReport>
  | ReturnType<typeof freshnessReport>;

export class AnalyticsReportsService {
  constructor(private readonly repository: AnalyticsRepository) {}

  async read(
    report: Report,
    rawQuery: Record<string, unknown>,
    scope: AnalyticsScope,
  ): Promise<AnalyticsReportResponseDto> {
    assertLocalPostgresScope(scope);
    const query = parseReportQuery(report, rawQuery);
    const dataset = await this.repository.readReports({
      scope,
      version: query.version,
      selection: report === 'freshness' ? undefined : query,
    });
    if (report === 'freshness') return freshnessReport(dataset, scope);
    const context = createReportContext(dataset, scope, query);
    switch (report) {
      case 'dashboard':
        return dashboardReport(context, query);
      case 'estates':
        return estateOverview(context, query);
      case 'divisions':
        return divisionOverview(context, query);
      case 'observations':
        return observationStatistics(context, query);
      case 'diseases':
        return diseaseDistribution(context);
      case 'filters':
        return reportingFilters(context, query);
      case 'suspected-vs-confirmed':
      case 'bottlenecks': {
        const {
          cursor: _cursor,
          limit: _limit,
          version: _version,
          ...filters
        } = query;
        const binding = JSON.stringify([
          report,
          filters,
          scope,
          context.meta.snapshotId,
          dataset.cursorRevision,
        ]);
        return report === 'bottlenecks'
          ? bottleneckReport(context, query, binding)
          : comparisonReport(context, query, binding);
      }
    }
  }
}
