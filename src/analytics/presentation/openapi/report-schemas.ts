import type { SchemaObject } from '@nestjs/swagger';
import { REVIEW_STATUSES } from '../../domain/reporting.js';

const text: SchemaObject = { type: 'string' };
const count: SchemaObject = { type: 'integer' };
const number: SchemaObject = { type: 'number' };
const bool: SchemaObject = { type: 'boolean' };
const date: SchemaObject = { type: 'string', format: 'date' };
const timestamp: SchemaObject = { type: 'string', format: 'date-time' };
const choice = (...values: string[]): SchemaObject => ({
  type: 'string',
  enum: values,
});
const nullable = (schema: SchemaObject): SchemaObject => ({
  ...schema,
  nullable: true,
});
const array = (items: SchemaObject): SchemaObject => ({ type: 'array', items });
const object = (properties: Record<string, SchemaObject>): SchemaObject => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const entity = { id: text, name: text };
const division = { ...entity, estateId: text };
const diseaseCount = { ...entity, count };
const period = choice('7', '30', '90', 'custom');
const measure = choice('suspected', 'confirmed', 'both');
const status = choice(...REVIEW_STATUSES);
const granularity = choice('day', 'week', 'month');
const metadata = {
  snapshotId: text,
  asOf: timestamp,
  timezone: choice('Asia/Colombo'),
  demo: bool,
};
const meta = object({ ...metadata, period: object({ from: date, to: date }) });
const legacy = {
  totalObservations: count,
  verified: count,
  awaitingReview: count,
  confirmedDiagnoses: count,
};
const metrics = {
  totalObservations: count,
  verified: count,
  awaitingReview: count,
  reviewed: count,
  flagged: count,
  reviewRatePercent: number,
  verificationRatePercent: number,
  flagRatePercent: number,
  countsByStatus: object(
    Object.fromEntries(REVIEW_STATUSES.map((value) => [value, count])),
  ),
};
const estate = {
  ...entity,
  ...metrics,
  confirmedDiagnoses: count,
  suspectedByDisease: array(object(diseaseCount)),
};
const divisionReport = {
  ...division,
  estateName: text,
  ...metrics,
  topSuspectedDisease: nullable(object({ ...diseaseCount, tied: bool })),
};
const trend = (counts: Record<string, SchemaObject>) =>
  object({
    plan: object({
      requested: granularity,
      granularity,
      reason: choice('none', 'daily-limit', 'bucket-limit'),
      requestedCount: count,
      count,
      chartable: bool,
    }),
    buckets: array(object({ start: date, end: date, label: text, ...counts })),
  });
const page = (row: SchemaObject) =>
  object({ rows: array(row), nextCursor: nullable(text) });
const diagnosis = {
  id: text,
  caseId: text,
  disease: object(entity),
  confirmedAt: timestamp,
};
const queueStats = {
  open: count,
  waitingOverSevenDays: count,
  averageOpenAgeDays: number,
};
const estateCounts = array(object({ estateId: text, count }));
const divisionCounts = array(object({ divisionId: text, count }));

export const reportSchemas = {
  legacyDashboard: object(legacy),
  dashboard: object({
    meta,
    ...metrics,
    confirmedDiagnoses: count,
    estatesWithObservations: count,
    expertReferrals: count,
    trend: trend({ count }),
    suspectedByDisease: array(object(diseaseCount)),
    estateSummaries: array(object(estate)),
  }),
  estates: object({
    meta,
    rows: array(object(estate)),
    totals: object({ ...metrics, confirmedDiagnoses: count }),
  }),
  divisions: object({
    meta,
    estates: array(object(entity)),
    rows: array(object(divisionReport)),
  }),
  observations: object({
    meta,
    ...metrics,
    awaitingReviewRatePercent: number,
    trend: trend({ count }),
    estates: array(object(estate)),
    divisions: array(object(divisionReport)),
  }),
  diseases: object({
    meta,
    estates: array(object(entity)),
    divisions: array(object(division)),
    rows: array(
      object({
        ...entity,
        suspected: count,
        percentage: number,
        confirmed: count,
        suspectedByEstate: estateCounts,
        suspectedByDivision: divisionCounts,
        confirmedByEstate: estateCounts,
        confirmedByDivision: divisionCounts,
      }),
    ),
  }),
  'suspected-vs-confirmed': object({
    meta,
    trend: trend({ suspected: count, confirmed: count, awaiting: count }),
    confirmedDiagnoses: count,
    byDisease: array(object({ ...entity, suspected: count, confirmed: count })),
    diagnoses: page(object({ ...diagnosis, observationId: text })),
    awaitingDiagnosis: object({
      total: count,
      caseIds: array(text),
      truncated: bool,
    }),
    unlinkedReferrals: object({
      total: count,
      referralIds: array(text),
      truncated: bool,
    }),
  }),
  bottlenecks: object({
    meta,
    ...queueStats,
    pendingCorrectionApprovals: count,
    averageAgeByStatus: object({
      submitted: number,
      resubmitted: number,
      in_review: number,
      correction_requested: number,
      referred: number,
      flagged: number,
    }),
    queue: page(
      object({
        id: text,
        divisionId: text,
        divisionName: text,
        estateId: text,
        estateName: text,
        status,
        capturedAt: timestamp,
        ageDays: count,
        overdue: bool,
        suspectedDisease: nullable(object(entity)),
        diagnosis: nullable(object(diagnosis)),
      }),
    ),
    byEstate: array(object({ ...entity, ...queueStats })),
    byDivision: array(object({ ...division, ...queueStats })),
  }),
  filters: object({
    meta,
    options: object({
      estates: array(object(entity)),
      divisions: array(object(division)),
      diseases: array(object(entity)),
      statuses: array(status),
      periods: array(period),
      measures: array(measure),
    }),
    applied: object({
      estateId: nullable(text),
      divisionId: nullable(text),
      period,
      diseaseId: nullable(text),
      query: text,
      statuses: array(status),
      measure,
    }),
    rows: array(object({ ...divisionReport, confirmedDiagnoses: count })),
  }),
  freshness: object({
    meta: object({ ...metadata, asOf: nullable(timestamp) }),
    checkedAt: nullable(timestamp),
    lastFullRefreshAt: nullable(timestamp),
    refreshSchedule: nullable(
      object({ frequency: text, localTime: text, timezone: text }),
    ),
    summary: object({
      total: count,
      fresh: count,
      delayed: count,
      unknown: count,
    }),
    datasets: array(
      object({
        ...entity,
        updatedAt: nullable(timestamp),
        frequency: nullable(text),
        status: choice('fresh', 'delayed', 'unknown'),
        ageHours: nullable(count),
      }),
    ),
  }),
  reportError: object({
    error: object({ code: text, message: text, correlationId: text }),
  }),
};
