import {
  countByBucket,
  summarize,
  topDisease,
} from '../domain/report-aggregates.js';
import {
  bucketPlan,
  percentage,
  REVIEW_STATUSES,
} from '../domain/reporting.js';
import type { ReportContext } from './report-populations.js';
import type { ReportQueryDto } from './report-query.js';

function sortedRows<
  T extends {
    id: string;
    name: string;
    totalObservations: number;
    awaitingReview: number;
    verified: number;
  },
>(rows: T[], query: ReportQueryDto): T[] {
  return rows.sort((a, b) => {
    const order =
      query.sort === 'name'
        ? a.name.localeCompare(b.name)
        : a[query.sort] - b[query.sort];
    return (
      order * (query.direction === 'desc' ? -1 : 1) || a.id.localeCompare(b.id)
    );
  });
}

function countTrend(context: ReportContext, query: ReportQueryDto) {
  const { plan, buckets } = bucketPlan(context.meta.period, query.granularity);
  const counts = countByBucket(
    buckets,
    context.captures.map((row) => row.observedOn),
  );
  return {
    plan,
    buckets: buckets.map((bucket, index) => ({
      ...bucket,
      count: counts[index],
    })),
  };
}

function suspectedCounts(
  context: ReportContext,
  rows: ReportContext['captures'],
) {
  return context.catalog.map((disease) => ({
    ...disease,
    count: rows.filter((row) => row.suspectedDiseaseId === disease.id).length,
  }));
}

export function estateOverview(context: ReportContext, query: ReportQueryDto) {
  const estateOf = (divisionId: string) =>
    context.divisionById.get(divisionId)?.estateId;
  const divisionOfObservation = new Map(
    context.captures.map((row) => [row.id, row.divisionId]),
  );
  const referralEstateOf = (observationId: string) => {
    const divisionId = divisionOfObservation.get(observationId);
    return divisionId ? estateOf(divisionId) : undefined;
  };
  const rows = context.estates.map((estate) => {
    const captures = context.captures.filter(
      (row) => estateOf(row.divisionId) === estate.id,
    );
    return {
      ...estate,
      ...summarize(captures),
      expertReferrals: context.selectedReferrals.filter(
        (row) => referralEstateOf(row.observationId) === estate.id,
      ).length,
      confirmedDiagnoses: context.confirmations.filter(
        (row) => estateOf(row.divisionId) === estate.id,
      ).length,
      suspectedByDisease: suspectedCounts(context, captures),
    };
  });
  return {
    meta: context.meta,
    rows: sortedRows(rows, query),
    totals: {
      ...summarize(context.captures),
      expertReferrals: context.selectedReferrals.length,
      confirmedDiagnoses: context.confirmations.length,
    },
  };
}

function divisionRows(context: ReportContext) {
  return context.divisions.map((division) => {
    const captures = context.captures.filter(
      (row) => row.divisionId === division.id,
    );
    return {
      ...division,
      estateName: context.estateById.get(division.estateId)?.name ?? '',
      ...summarize(captures),
      topSuspectedDisease: topDisease(captures, context.catalog),
    };
  });
}

export function divisionOverview(
  context: ReportContext,
  query: ReportQueryDto,
) {
  return {
    meta: context.meta,
    estates: context.estates,
    rows: sortedRows(divisionRows(context), query),
  };
}

export function dashboardReport(context: ReportContext, query: ReportQueryDto) {
  return {
    meta: context.meta,
    ...summarize(context.captures),
    confirmedDiagnoses: context.confirmations.length,
    estatesWithObservations: new Set(
      context.captures.map(
        (row) => context.divisionById.get(row.divisionId)?.estateId,
      ),
    ).size,
    expertReferrals: context.selectedReferrals.length,
    trend: countTrend(context, query),
    suspectedByDisease: suspectedCounts(context, context.captures),
    estateSummaries: estateOverview(context, query).rows,
  };
}

export function observationStatistics(
  context: ReportContext,
  query: ReportQueryDto,
) {
  const summary = summarize(context.captures);
  return {
    meta: context.meta,
    ...summary,
    awaitingReviewRatePercent: percentage(
      summary.awaitingReview,
      summary.totalObservations,
    ),
    trend: countTrend(context, query),
    estates: estateOverview(context, query).rows,
    divisions: divisionOverview(context, query).rows,
  };
}

export function diseaseDistribution(context: ReportContext) {
  const counts = suspectedCounts(context, context.captures);
  const total = counts.reduce((sum, row) => sum + row.count, 0);
  const rows = counts.map(({ id, name, count }) => ({
    id,
    name,
    suspected: count,
    percentage: percentage(count, total),
    confirmed: context.confirmations.filter((row) => row.disease.id === id)
      .length,
    suspectedByEstate: context.estates.map(({ id: estateId }) => ({
      estateId,
      count: context.captures.filter(
        (row) =>
          row.suspectedDiseaseId === id &&
          context.divisionById.get(row.divisionId)?.estateId === estateId,
      ).length,
    })),
    suspectedByDivision: context.divisions.map(({ id: divisionId }) => ({
      divisionId,
      count: context.captures.filter(
        (row) => row.suspectedDiseaseId === id && row.divisionId === divisionId,
      ).length,
    })),
    confirmedByEstate: context.estates.map(({ id: estateId }) => ({
      estateId,
      count: context.confirmations.filter(
        (row) =>
          row.disease.id === id &&
          context.divisionById.get(row.divisionId)?.estateId === estateId,
      ).length,
    })),
    confirmedByDivision: context.divisions.map(({ id: divisionId }) => ({
      divisionId,
      count: context.confirmations.filter(
        (row) => row.disease.id === id && row.divisionId === divisionId,
      ).length,
    })),
  }));
  return {
    meta: context.meta,
    estates: context.estates,
    divisions: context.divisions,
    rows,
  };
}

export function reportingFilters(
  context: ReportContext,
  query: ReportQueryDto,
) {
  return {
    meta: context.meta,
    options: {
      estates: context.allowedEstates,
      divisions: context.allowedDivisions,
      diseases: context.catalog,
      statuses: REVIEW_STATUSES,
      periods: ['7', '30', '90', 'custom'],
      measures: ['suspected', 'confirmed', 'both'],
    },
    applied: {
      estateId: query.estateId ?? null,
      divisionId: query.divisionId ?? null,
      period: query.period,
      diseaseId: query.diseaseId ?? null,
      query: query.query ?? '',
      statuses: query.statuses,
      measure: query.measure,
    },
    rows: divisionRows(context)
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map((row) => ({
        ...row,
        confirmedDiagnoses: context.confirmations.filter(
          (confirmation) => confirmation.divisionId === row.id,
        ).length,
      })),
  };
}
