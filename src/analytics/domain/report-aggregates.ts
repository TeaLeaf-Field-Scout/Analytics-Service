import type {
  DiseaseCatalogEntry,
  Observation,
  ObservationReviewStatus,
} from './analytics.models.js';
import {
  countObservationsByStatus,
  countAwaitingReview,
  countReviewedObservations,
} from './analytics.calculations.js';
import { daysBetween, openStatus, percentage } from './reporting.js';

export function summarize(rows: readonly Observation[]) {
  const countsByStatus = countObservationsByStatus(rows);
  const totalObservations = rows.length;
  const awaitingReview = countAwaitingReview(countsByStatus);
  const reviewed = countReviewedObservations(countsByStatus);
  const { verified, flagged } = countsByStatus;
  return {
    totalObservations,
    verified,
    awaitingReview,
    reviewed,
    flagged,
    reviewRatePercent: percentage(reviewed, totalObservations),
    verificationRatePercent: percentage(verified, totalObservations),
    flagRatePercent: percentage(flagged, totalObservations),
    countsByStatus,
  };
}

export function uniqueBy<T>(
  records: readonly T[],
  key: (row: T) => string,
): T[] {
  return [...new Map(records.map((row) => [key(row), row])).values()];
}

export function topDisease(
  rows: readonly { suspectedDiseaseId: string | null }[],
  catalog: readonly DiseaseCatalogEntry[],
) {
  const choices = catalog
    .map((disease) => ({
      ...disease,
      count: rows.filter((row) => row.suspectedDiseaseId === disease.id).length,
    }))
    .filter(({ count }) => count > 0)
    .sort((a, b) => b.count - a.count);
  const first = choices[0];
  return first ? { ...first, tied: choices[1]?.count === first.count } : null;
}

export function countByBucket(
  buckets: readonly { start: string; end: string }[],
  days: readonly string[],
) {
  return buckets.map(
    ({ start, end }) => days.filter((day) => day >= start && day <= end).length,
  );
}

export const OVERDUE_DAYS = 7;
export const AGE_STATUSES = [
  'submitted',
  'resubmitted',
  'in_review',
  'correction_requested',
  'referred',
  'flagged',
] as const;

export function queueStats<
  T extends { status: ObservationReviewStatus; ageDays: number },
>(rows: readonly T[]) {
  const open = rows.filter((row) => openStatus(row.status));
  return {
    open: open.length,
    waitingOverSevenDays: open.filter((row) => row.ageDays > OVERDUE_DAYS)
      .length,
    averageOpenAgeDays: averageAge(open),
  };
}

export function ageOn(capturedOn: string, referenceDay: string): number {
  return Math.max(0, daysBetween(capturedOn, referenceDay));
}

export function averageAge(rows: readonly { ageDays: number }[]): number {
  return rows.length
    ? rows.reduce((sum, row) => sum + row.ageDays, 0) / rows.length
    : 0;
}
