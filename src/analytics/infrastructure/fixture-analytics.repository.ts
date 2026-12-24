import type {
  AnalyticsRepository,
  DashboardDataset,
  DashboardReadRequest,
  ReportingDateRange,
  ReportDataset,
} from '../application/analytics.repository.js';
import { pairAllowsDivision, validateExactPairs } from '../application/exact-pair-authorization.js';
import { ReportError } from '../application/report-query.js';
import {
  practiceDiagnoses,
  practiceDiseaseCatalog,
  practiceDivisions,
  practiceEstates,
  practiceObservations,
  practiceReferrals,
} from './analytics-records.fixture.js';
import {
  refreshSchedule,
  reportDiagnoses,
  reportObservations,
  reportReferrals,
  reportSnapshot,
  reviewHistory,
  sourceFreshness,
} from './report-records.fixture.js';

const snapshot: DashboardDataset['snapshot'] = Object.freeze({
  version: 'practice-v1',
  demo: true,
  asOf: null,
  checkedAt: null,
  lastFullRefreshAt: null,
});

function isInPeriod(date: string, period?: ReportingDateRange): boolean {
  return !period || (date >= period.from && date <= period.to);
}

export class FixtureAnalyticsRepository implements AnalyticsRepository {
  async readReports(
    request: Pick<DashboardReadRequest, 'scope' | 'version'>,
  ): Promise<ReportDataset> {
    const dataset = await this.readDashboard(request);
    const { scope } = request;
    const divisions = this.scopeDivisions(scope);
    const estateIds = new Set(divisions.map((division) => division.estateId));
    const ids = new Set(
      dataset.observations.map((observation) => observation.id),
    );
    const fixtureOnly = scope.kind === 'fixture-only';
    const diagnosisIds = new Set(dataset.diagnoses.map(({ id }) => id));
    return Object.freeze({
      ...dataset,
      snapshot: fixtureOnly
        ? reportSnapshot
        : Object.freeze({
            ...reportSnapshot,
            lastFullRefreshAt: null,
            checkedAt: null,
          }),
      estates: Object.freeze(
        practiceEstates.filter((estate) => estateIds.has(estate.id)),
      ),
      divisions: Object.freeze(divisions),
      catalog: practiceDiseaseCatalog,
      observations: Object.freeze(
        reportObservations.filter((row) => ids.has(row.id)),
      ),
      diagnoses: Object.freeze(
        reportDiagnoses.filter(({ id }) => diagnosisIds.has(id)),
      ),
      referrals: Object.freeze(
        reportReferrals.filter((row) => ids.has(row.observationId)),
      ),
      reviewHistory: Object.freeze(
        reviewHistory.filter((row) => ids.has(row.observationId)),
      ),
      sources: fixtureOnly ? sourceFreshness : Object.freeze([]),
      refreshSchedule: fixtureOnly ? refreshSchedule : null,
    });
  }

  exactPairCatalogue(workspaceId: string) {
    if (workspaceId === 'synthetic-workspace-one') {
      return { estates: practiceEstates, divisions: practiceDivisions };
    }
    if (workspaceId === 'synthetic-workspace-two') {
      return {
        estates: practiceEstates.filter(estate => estate.id === 'est-02'),
        divisions: practiceDivisions.filter(division => division.estateId === 'est-02'),
      };
    }
    throw new ReportError(503, 'ANALYTICS_UNAVAILABLE', 'The synthetic workspace is unavailable.');
  }

  private scopeDivisions(scope: DashboardReadRequest['scope']) {
    if (scope.kind === 'exact-dashboard') {
      const pairs = validateExactPairs(scope.pairs, this.exactPairCatalogue(scope.workspaceId));
      return practiceDivisions.filter(division => pairAllowsDivision(pairs, division));
    }
    return practiceDivisions.filter(
      (division) =>
        scope.kind === 'fixture-only' ||
        (scope.kind === 'authorized' &&
          scope.estateIds.includes(division.estateId) &&
          (scope.divisionIds === undefined ||
            scope.divisionIds.includes(division.id))),
    );
  }

  async readDashboard({
    scope,
    period,
    version,
  }: DashboardReadRequest): Promise<DashboardDataset> {
    if (scope.kind === 'local-practice-postgres') {
      throw new ReportError(
        403,
        'FORBIDDEN',
        'This scope is unavailable in fixture mode.',
      );
    }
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
    if (version !== undefined && version !== snapshot.version) {
      throw new ReportError(
        409,
        'SNAPSHOT_EXPIRED',
        'Requested practice dataset version is unavailable.',
      );
    }

    const divisionIds = new Set(
      this.scopeDivisions(scope).map((division) => division.id),
    );
    const scopedObservations = practiceObservations.filter((observation) =>
      divisionIds.has(observation.divisionId),
    );
    const observationIds = new Set(scopedObservations.map(({ id }) => id));
    const referralIds = new Set(
      practiceReferrals
        .filter((referral) => observationIds.has(referral.observationId))
        .map(({ id }) => id),
    );

    return Object.freeze({
      snapshot,
      observations: Object.freeze(
        scopedObservations.filter((observation) =>
          isInPeriod(observation.observedOn, period),
        ),
      ),
      diagnoses: Object.freeze(
        practiceDiagnoses.filter(
          (diagnosis) =>
            referralIds.has(diagnosis.referralId) &&
            (!period ||
              (diagnosis.status === 'confirmed' &&
                isInPeriod(diagnosis.confirmedOn, period))),
        ),
      ),
    });
  }
}
