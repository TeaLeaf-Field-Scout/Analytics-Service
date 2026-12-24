import type { AnalyticsScope } from './analytics.repository.js';
import { ReportError } from './report-query.js';

export function assertLocalPractice(): void {
  if (
    process.env.NODE_ENV !== 'development' &&
    process.env.NODE_ENV !== 'test'
  ) {
    throw new ReportError(
      503,
      'ANALYTICS_UNAVAILABLE',
      'Synthetic Analytics requires explicit development or test mode.',
    );
  }
}

export function assertLocalPostgresScope(scope: AnalyticsScope): void {
  if (scope.kind === 'local-practice-postgres') assertLocalPractice();
}
