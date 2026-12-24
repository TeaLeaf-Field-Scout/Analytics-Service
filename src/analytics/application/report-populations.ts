import type {
  AnalyticsScope,
  ReportDataset,
  ReviewEvent,
} from './analytics.repository.js';
import type { ReportQueryDto } from './report-query.js';
import { ReportError, resolvePeriod } from './report-query.js';
import { pairAllowsDivision, validateExactPairs } from './exact-pair-authorization.js';
import { uniqueBy } from '../domain/report-aggregates.js';
import { REPORT_TIMEZONE, reportingDay, within } from '../domain/reporting.js';

function isInvalidatedAtCutoff(
  invalidatedAt: string | null | undefined,
  cutoff: number,
): boolean {
  if (invalidatedAt === null || invalidatedAt === undefined) return false;
  const parsed = Date.parse(invalidatedAt);
  // Fail closed when invalidatedAt is unparseable, matching SQL invalidated_at > $2.
  return !Number.isFinite(parsed) || parsed <= cutoff;
}

export function scopeAllowsDivision(
  scope: AnalyticsScope,
  division: { id: string; estateId: string },
): boolean {
  return (
    scope.kind === 'fixture-only' ||
    scope.kind === 'local-practice-postgres' ||
    (scope.kind === 'exact-dashboard' && pairAllowsDivision(scope.pairs, division)) ||
    (scope.kind === 'authorized' &&
      scope.estateIds.includes(division.estateId) &&
      (scope.divisionIds === undefined ||
        scope.divisionIds.includes(division.id)))
  );
}

export function createReportContext(
  dataset: ReportDataset,
  scope: AnalyticsScope,
  query: ReportQueryDto,
) {
  const { snapshot } = dataset;
  if (!snapshot.asOf || !Number.isFinite(Date.parse(snapshot.asOf)))
    throw new ReportError(
      503,
      'ANALYTICS_UNAVAILABLE',
      'The reporting cutoff is unavailable.',
    );
  const referenceDay = reportingDay(snapshot.asOf);
  const cutoff = Date.parse(snapshot.asOf);
  const period = resolvePeriod(query, referenceDay);
  if (scope.kind === 'exact-dashboard') validateExactPairs(scope.pairs, dataset);
  const allowedDivisions = uniqueBy(dataset.divisions, (row) => row.id).filter(
    (row) => scopeAllowsDivision(scope, row),
  );
  const allowedEstateIds = new Set(
    allowedDivisions.map(({ estateId }) => estateId),
  );
  const allowedEstates = uniqueBy(dataset.estates, (row) => row.id).filter(
    ({ id }) =>
      allowedEstateIds.has(id) ||
      scope.kind === 'fixture-only' ||
      scope.kind === 'local-practice-postgres' ||
      (scope.kind === 'authorized' && scope.divisionIds === undefined && scope.estateIds.includes(id)),
  );
  const catalog = uniqueBy(dataset.catalog, (row) => row.id);
  if (
    (query.estateId &&
      !allowedEstates.some(({ id }) => id === query.estateId)) ||
    (query.divisionId &&
      !allowedDivisions.some(({ id }) => id === query.divisionId))
  ) {
    throw new ReportError(
      403,
      'FORBIDDEN',
      'The requested reporting scope is unavailable.',
    );
  }
  const division = allowedDivisions.find(({ id }) => id === query.divisionId);
  if (query.estateId && division && division.estateId !== query.estateId) {
    throw new ReportError(
      400,
      'VALIDATION_ERROR',
      'The division does not belong to the estate.',
    );
  }
  if (scope.kind !== 'exact-dashboard' && query.diseaseId && !catalog.some(({ id }) => id === query.diseaseId)) {
    throw new ReportError(400, 'VALIDATION_ERROR', 'Unknown diseaseId.');
  }
  const search = query.query?.toLowerCase();
  const divisions = allowedDivisions.filter(
    (row) =>
      (!query.estateId || query.estateId === row.estateId) &&
      (!query.divisionId || query.divisionId === row.id) &&
      (!search || (row.name + ' ' + row.id).toLowerCase().includes(search)),
  );
  const divisionById = new Map(divisions.map((row) => [row.id, row]));
  const estateById = new Map(allowedEstates.map((row) => [row.id, row]));
  const selectedEstateIds = new Set(divisions.map(({ estateId }) => estateId));
  const estates = allowedEstates.filter(({ id }) =>
    query.divisionId || search
      ? selectedEstateIds.has(id)
      : !query.estateId || id === query.estateId,
  );
  const diseaseById = new Map(catalog.map((row) => [row.id, row]));
  const history = new Map<string, ReviewEvent>();
  for (const event of dataset.reviewHistory) {
    if (event.effectiveOn > referenceDay) continue;
    const previous = history.get(event.observationId);
    if (
      !previous ||
      event.effectiveOn > previous.effectiveOn ||
      (event.effectiveOn === previous.effectiveOn &&
        event.sequence > previous.sequence)
    ) {
      history.set(event.observationId, event);
    }
  }
  const scoped = uniqueBy(dataset.observations, (row) => row.id)
    .filter(
      (row) =>
        divisionById.has(row.divisionId) &&
        Date.parse(row.capturedAt) <= cutoff,
    )
    .map((row) => ({
      ...row,
      observedOn: reportingDay(row.capturedAt),
      capturedAt: new Date(row.capturedAt).toISOString(),
    }));
  const observationById = new Map(scoped.map((row) => [row.id, row]));
  const captures = scoped
    .filter(
      (row) =>
        within(row.observedOn, period) &&
        (!query.diseaseId || row.suspectedDiseaseId === query.diseaseId),
    )
    .map((row) => {
      const state = history.get(row.id);
      if (!state)
        throw new ReportError(
          503,
          'ANALYTICS_UNAVAILABLE',
          'Review state is unavailable.',
        );
      return {
        ...row,
        status: state.status,
        correctionApprovalPending: state.correctionApprovalPending,
      };
    });
  const referrals = uniqueBy(dataset.referrals, (row) => row.id).filter(
    (row) =>
      observationById.has(row.observationId) && row.referredOn <= referenceDay,
  );
  const referralById = new Map(referrals.map((row) => [row.id, row]));
  const effectiveDiagnoses = uniqueBy(
    dataset.diagnoses,
    (row) => row.id,
  ).flatMap((diagnosis) => {
    const referral = referralById.get(diagnosis.referralId);
    if (
      !referral?.caseId ||
      diagnosis.status !== 'confirmed' ||
      !(Date.parse(diagnosis.confirmedAt) <= cutoff) ||
      isInvalidatedAtCutoff(diagnosis.invalidatedAt, cutoff)
    )
      return [];
    if (
      diagnosis.caseId !== undefined &&
      diagnosis.caseId !== referral.caseId
    ) {
      throw new ReportError(
        503,
        'ANALYTICS_UNAVAILABLE',
        'A diagnosis relationship is unavailable.',
      );
    }
    const observation = observationById.get(referral.observationId);
    const disease = diseaseById.get(diagnosis.diseaseId);
    if (!observation || !disease)
      throw new ReportError(
        503,
        'ANALYTICS_UNAVAILABLE',
        'A diagnosis relationship is unavailable.',
      );
    return [
      {
        id: diagnosis.id,
        caseId: referral.caseId,
        observationId: observation.id,
        divisionId: observation.divisionId,
        disease,
        confirmedOn: reportingDay(diagnosis.confirmedAt),
        confirmedAt: new Date(diagnosis.confirmedAt).toISOString(),
      },
    ];
  });
  const diseaseId = query.diseaseId;
  // Protected selectors may use a category represented in the selected authorized
  // locations through the cutoff, even when the requested period has no matches.
  if (scope.kind === 'exact-dashboard' && diseaseId &&
      (!diseaseById.has(diseaseId) || (!scoped.some(row => row.suspectedDiseaseId === diseaseId) &&
        !effectiveDiagnoses.some(row => row.disease.id === diseaseId)))) {
    throw new ReportError(403, 'FORBIDDEN', 'The requested reporting scope is unavailable.');
  }
  const confirmations = effectiveDiagnoses.filter(
    (row) =>
      within(row.confirmedOn, period) &&
      (!query.diseaseId || row.disease.id === query.diseaseId),
  );
  const captureById = new Map(captures.map((row) => [row.id, row]));
  const selectedReferrals = referrals.filter((row) =>
    captureById.has(row.observationId),
  );
  const confirmedCases = new Set(
    effectiveDiagnoses.map(({ caseId }) => caseId),
  );
  const waiting = uniqueBy(
    selectedReferrals.flatMap((row) => {
      const capture = captureById.get(row.observationId);
      return row.caseId &&
        row.awaitingDiagnosis !== false &&
        !confirmedCases.has(row.caseId) &&
        capture
        ? [{ caseId: row.caseId, capturedOn: capture.observedOn }]
        : [];
    }),
    (row) => row.caseId,
  );
  return {
    meta: {
      snapshotId: snapshot.version,
      asOf: snapshot.asOf,
      timezone: REPORT_TIMEZONE,
      demo: snapshot.demo,
      period,
    },
    referenceDay,
    captures,
    confirmations,
    effectiveDiagnoses,
    selectedReferrals,
    waiting,
    estates,
    divisions,
    allowedEstates,
    allowedDivisions,
    catalog,
    divisionById,
    estateById,
    diseaseById,
  };
}

export type ReportContext = ReturnType<typeof createReportContext>;

export function populatedCatalogue(context: ReportContext) {
  const observed = new Set(context.captures.map(row => row.suspectedDiseaseId));
  for (const diagnosis of context.confirmations) observed.add(diagnosis.disease.id);
  return context.catalog.filter(disease => observed.has(disease.id));
}
