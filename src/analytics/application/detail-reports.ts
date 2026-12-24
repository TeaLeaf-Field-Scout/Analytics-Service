import {
  resolveCursorKeyRing,
  signCursorToken,
  verifyCursorToken,
  type CursorKeyRing,
} from './cursor-signing.js';
import {
  AGE_STATUSES,
  ageOn,
  averageAge,
  countByBucket,
  OVERDUE_DAYS,
  queueStats,
} from '../domain/report-aggregates.js';
import {
  bucketPlan,
  openStatus,
  REPORT_TIMEZONE,
} from '../domain/reporting.js';
import type { AnalyticsScope, ReportDataset } from './analytics.repository.js';
import type { ReportContext } from './report-populations.js';
import { ReportError } from './report-query.js';
import type { ReportQueryDto } from './report-query.js';

let defaultCursorKeyRing: CursorKeyRing | undefined;

function getDefaultCursorKeyRing(): CursorKeyRing {
  defaultCursorKeyRing ??= resolveCursorKeyRing(process.env);
  return defaultCursorKeyRing;
}

function paginate<T extends { id: string }>(
  rows: T[],
  query: ReportQueryDto,
  binding: string,
  keyRing: CursorKeyRing = getDefaultCursorKeyRing(),
) {
  const index = query.cursor
    ? rows.findIndex(({ id }) => verifyCursorToken(query.cursor!, binding, id, keyRing))
    : -1;
  if (query.cursor && index === -1)
    throw new ReportError(
      400,
      'VALIDATION_ERROR',
      'Invalid or expired report cursor.',
    );
  const start = index + 1;
  const page = rows.slice(start, start + query.limit);
  return {
    rows: page,
    nextCursor:
      start + page.length < rows.length
        ? signCursorToken(binding, page[page.length - 1].id, keyRing)
        : null,
  };
}

function preview(ids: string[]) {
  return {
    total: ids.length,
    ids: ids.sort().slice(0, 100),
    truncated: ids.length > 100,
  };
}

export function comparisonReport(
  context: ReportContext,
  query: ReportQueryDto,
  binding: string,
  keyRing?: CursorKeyRing,
) {
  const { plan, buckets } = bucketPlan(context.meta.period, query.granularity);
  const suspected = countByBucket(
    buckets,
    context.captures.map((row) => row.observedOn),
  );
  const confirmed = countByBucket(
    buckets,
    context.confirmations.map((row) => row.confirmedOn),
  );
  const awaiting = countByBucket(
    buckets,
    context.waiting.map((row) => row.capturedOn),
  );
  const diagnoses = context.confirmations
    .map(({ id, caseId, observationId, disease, confirmedAt }) => ({
      id,
      caseId,
      observationId,
      disease,
      confirmedAt,
    }))
    .sort(
      (a, b) =>
        a.confirmedAt.localeCompare(b.confirmedAt) || a.id.localeCompare(b.id),
    );
  const waiting = preview(context.waiting.map(({ caseId }) => caseId));
  const unlinked = preview(
    context.selectedReferrals.filter((row) => !row.caseId).map(({ id }) => id),
  );
  return {
    meta: context.meta,
    trend: {
      plan,
      buckets: buckets.map((bucket, index) => ({
        ...bucket,
        suspected: suspected[index],
        confirmed: confirmed[index],
        awaiting: awaiting[index],
      })),
    },
    confirmedDiagnoses: diagnoses.length,
    byDisease: context.catalog.map((disease) => ({
      ...disease,
      suspected: context.captures.filter(
        (row) => row.suspectedDiseaseId === disease.id,
      ).length,
      confirmed: context.confirmations.filter(
        (row) => row.disease.id === disease.id,
      ).length,
    })),
    diagnoses: paginate(diagnoses, query, binding, keyRing),
    awaitingDiagnosis: {
      total: waiting.total,
      caseIds: waiting.ids,
      truncated: waiting.truncated,
    },
    unlinkedReferrals: {
      total: unlinked.total,
      referralIds: unlinked.ids,
      truncated: unlinked.truncated,
    },
  };
}

function bottleneckRows(context: ReportContext) {
  return context.captures.map((row) => {
    const division = context.divisionById.get(row.divisionId);
    const ageDays = ageOn(row.observedOn, context.referenceDay);
    return {
      id: row.id,
      divisionId: row.divisionId,
      divisionName: division?.name ?? '',
      estateId: division?.estateId ?? '',
      estateName: context.estateById.get(division?.estateId ?? '')?.name ?? '',
      status: row.status,
      capturedAt: row.capturedAt,
      ageDays,
      suspectedDisease:
        row.suspectedDiseaseId === null
          ? null
          : (context.diseaseById.get(row.suspectedDiseaseId) ?? null),
    };
  });
}

type BottleneckRow = ReturnType<typeof bottleneckRows>[number];

function openQueue<T extends BottleneckRow>(rows: T[]) {
  return rows.filter(row => openStatus(row.status))
    .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt) || a.id.localeCompare(b.id));
}

function pendingCorrectionApprovals(context: ReportContext) {
  return context.captures.filter(row => row.correctionApprovalPending).length;
}

function averageAgeByStatus<T>(rows: BottleneckRow[], average: (population: BottleneckRow[]) => T) {
  return Object.fromEntries(AGE_STATUSES.map(status => [
    status, average(rows.filter(row => row.status === status)),
  ]));
}

/**
 * Provisional deterministic technical tie-breaker (`confirmedAt DESC`, then `id ASC`)
 * pending an authoritative Cases-team diagnosis-precedence policy.
 * Not an approved business rule.
 */
export function selectBottleneckDiagnosis<
  T extends { id: string; observationId: string; confirmedAt: string },
>(diagnoses: readonly T[], observationId: string): T | null {
  let best: T | null = null;
  let bestMs = -Infinity;
  for (const item of diagnoses) {
    if (item.observationId !== observationId) continue;
    const ms = Date.parse(item.confirmedAt);
    if (!Number.isFinite(ms)) continue;
    if (
      best === null ||
      ms > bestMs ||
      (ms === bestMs && item.id.localeCompare(best.id) < 0)
    ) {
      best = item;
      bestMs = ms;
    }
  }
  return best;
}

export function bottleneckReport(
  context: ReportContext,
  query: ReportQueryDto,
  binding: string,
  keyRing?: CursorKeyRing,
) {
  const rows = bottleneckRows(context).map(({ suspectedDisease, ...row }) => {
    const diagnosis = selectBottleneckDiagnosis(context.effectiveDiagnoses, row.id);
    return {
      ...row,
      overdue: row.ageDays > OVERDUE_DAYS,
      suspectedDisease,
      diagnosis: diagnosis
        ? { id: diagnosis.id, caseId: diagnosis.caseId, disease: diagnosis.disease, confirmedAt: diagnosis.confirmedAt }
        : null,
    };
  });
  return {
    meta: context.meta,
    ...queueStats(rows),
    pendingCorrectionApprovals: pendingCorrectionApprovals(context),
    averageAgeByStatus: averageAgeByStatus(rows, averageAge),
    queue: paginate(openQueue(rows), query, binding, keyRing),
    byEstate: context.estates.map(({ id, name }) => ({
      id,
      name,
      ...queueStats(rows.filter((row) => row.estateId === id)),
    })),
    byDivision: context.divisions.map(({ id, name, estateId }) => ({
      id,
      name,
      estateId,
      ...queueStats(rows.filter((row) => row.divisionId === id)),
    })),
  };
}

export function protectedBottleneckReport(
  context: ReportContext,
  query: ReportQueryDto,
  binding: string,
  keyRing?: CursorKeyRing,
) {
  const rows = bottleneckRows(context);
  const open = openQueue(rows);
  const divideAge = (items: BottleneckRow[]) => items.length ? averageAge(items) : null;
  const stats = (items: BottleneckRow[]) => ({ open: items.length, averageOpenAgeDays: divideAge(items) });
  return {
    meta: context.meta,
    ...stats(open),
    pendingCorrectionApprovals: pendingCorrectionApprovals(context),
    averageAgeByStatus: averageAgeByStatus(rows, divideAge),
    queue: paginate(open.map(({ suspectedDisease, ...row }) => ({
      ...row, suspectedDisease: suspectedDisease && { id: suspectedDisease.id, name: suspectedDisease.name },
    })), query, binding, keyRing),
    byEstate: context.estates.map(({ id, name }) => ({
      id, name, ...stats(open.filter(row => row.estateId === id)),
    })),
    byDivision: context.divisions.map(({ id, name, estateId }) => ({
      id, name, estateId, ...stats(open.filter(row => row.estateId === estateId && row.divisionId === id)),
    })),
  };
}

export function freshnessReport(dataset: ReportDataset, scope: AnalyticsScope) {
  const { snapshot } = dataset;
  const fixtureOnly =
    scope.kind === 'fixture-only' || scope.kind === 'local-practice-postgres';
  const checkedAt = fixtureOnly ? snapshot.checkedAt : null;
  const datasets = (fixtureOnly ? dataset.sources : []).map(
    ({ id, name, updatedAt, expectedDueAt, frequency }) => {
      const checked = Date.parse(checkedAt ?? '');
      const updated = Date.parse(updatedAt ?? '');
      const due = Date.parse(expectedDueAt ?? '');
      const valid = Number.isFinite(checked - updated) && updated <= checked;
      return {
        id,
        name,
        updatedAt: valid ? new Date(updated).toISOString() : null,
        frequency,
        status:
          !valid || !Number.isFinite(due) || due < updated
            ? ('unknown' as const)
            : checked >= due
              ? ('delayed' as const)
              : ('fresh' as const),
        ageHours: valid ? Math.floor((checked - updated) / 3_600_000) : null,
      };
    },
  );
  return {
    meta: {
      snapshotId: snapshot.version,
      asOf: fixtureOnly ? snapshot.asOf : null,
      timezone: REPORT_TIMEZONE,
      demo: snapshot.demo,
    },
    checkedAt,
    lastFullRefreshAt: fixtureOnly ? snapshot.lastFullRefreshAt : null,
    refreshSchedule: fixtureOnly ? dataset.refreshSchedule : null,
    summary: {
      total: datasets.length,
      fresh: datasets.filter((row) => row.status === 'fresh').length,
      delayed: datasets.filter((row) => row.status === 'delayed').length,
      unknown: datasets.filter((row) => row.status === 'unknown').length,
    },
    datasets,
  };
}
