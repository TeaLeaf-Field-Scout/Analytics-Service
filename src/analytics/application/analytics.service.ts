import {
  countAwaitingReview,
  countConfirmedDiagnoses,
  countObservations,
  countObservationsByStatus,
  countVerifiedObservations,
} from '../domain/analytics.calculations.js';
import type {
  AnalyticsRepository,
  DashboardReadRequest,
} from './analytics.repository.js';
import type { DashboardResponseDto } from './dashboard-response.dto.js';
import { assertLocalPostgresScope } from './local-scope.js';

export class AnalyticsService {
  constructor(private readonly repository: AnalyticsRepository) {}

  async getDashboard(
    request: DashboardReadRequest,
  ): Promise<DashboardResponseDto> {
    assertLocalPostgresScope(request.scope);
    const { observations, diagnoses } =
      await this.repository.readDashboard(request);
    const statusCounts = countObservationsByStatus(observations);

    return {
      totalObservations: countObservations(observations),
      verified: countVerifiedObservations(statusCounts),
      awaitingReview: countAwaitingReview(statusCounts),
      confirmedDiagnoses: countConfirmedDiagnoses(diagnoses),
    };
  }
}
