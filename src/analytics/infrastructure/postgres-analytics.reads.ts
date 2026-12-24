import { createHash } from 'node:crypto';
import type {
  AnalyticsRepository,
  DashboardDataset,
  DashboardReadRequest,
  ReportDataset,
  ReportDiagnosis,
  ReportObservation,
  ReportReadRequest,
  ReviewEvent,
  SourceFreshness,
} from '../application/analytics.repository.js';
import {
  CASE_STATUSES,
  type Case,
  type Division,
  type Estate,
  type DiseaseCatalogEntry,
} from '../domain/analytics.models.js';
import {
  type AuthorizedPair,
  validateExactPairs,
} from '../application/exact-pair-authorization.js';
import { assertLocalPractice } from '../application/local-scope.js';
import { ReportError } from '../application/report-query.js';
import {
  addDays,
  reportingDay,
  REVIEW_STATUSES,
  within,
} from '../domain/reporting.js';
import {
  CATALOG_SQL,
  DIAGNOSES_SQL,
  DIVISIONS_SQL,
  ESTATES_SQL,
  EXACT_PAIR_DIVISIONS_SQL,
  FRESHNESS_SQL,
  OBSERVATIONS_SQL,
  REFERRALS_SQL,
  SNAPSHOT_SQL,
} from './postgres-report-queries.js';

type SnapshotRow = {
  id: string;
  source_version: string;
  as_of: Date | string;
  published_at: Date | string;
  demo: boolean;
  schedule_frequency: string | null;
  schedule_local_time: string | null;
  schedule_timezone: string | null;
};

interface ObservationRow {
  id: string;
  divisionId: string;
  suspectedDiseaseId: string | null;
  captured_at: Date | string;
  effective_at: Date | string;
  sequence_no: number;
  status: string;
  correction_approval_pending: boolean;
}

interface ReferralRow {
  id: string;
  observationId: string;
  referred_at: Date | string;
  caseId: string | null;
  caseLinkedAt: Date | string | null;
  caseStatus: string | null;
  awaitingDiagnosis: boolean | null;
}

interface DiagnosisRow {
  id: string;
  referralId: string;
  caseId: string;
  diseaseId: string;
  recorded_at: Date | string;
  confirmed_at: Date | string | null;
  invalidated_at: Date | string | null;
}

type FreshnessRow = Pick<SourceFreshness, 'id' | 'name' | 'frequency'> & {
  updated_at: Date | string | null;
  checked_at: Date | string | null;
  expected_due_at: Date | string | null;
};

function instant(value: Date | string): string {
  return (typeof value === 'string' ? new Date(value) : value).toISOString();
}

function mapObservation(row: ObservationRow): [ReportObservation, ReviewEvent] {
  const status = REVIEW_STATUSES.find((candidate) => candidate === row.status);
  if (
    !status ||
    !Number.isSafeInteger(row.sequence_no) ||
    row.sequence_no < 1
  ) {
    throw new Error('Invalid database review state.');
  }
  const capturedAt = instant(row.captured_at);
  return [
    {
      id: row.id,
      divisionId: row.divisionId,
      suspectedDiseaseId: row.suspectedDiseaseId,
      capturedAt,
      observedOn: reportingDay(capturedAt),
      status,
    },
    {
      observationId: row.id,
      sequence: row.sequence_no,
      status,
      effectiveOn: reportingDay(instant(row.effective_at)),
      correctionApprovalPending: row.correction_approval_pending,
    },
  ];
}

function mapDiagnosis(row: DiagnosisRow, asOf: string): ReportDiagnosis {
  const base = {
    id: row.id,
    referralId: row.referralId,
    caseId: row.caseId,
    diseaseId: row.diseaseId,
    recordedOn: reportingDay(instant(row.recorded_at)),
    invalidatedAt: row.invalidated_at ? instant(row.invalidated_at) : null,
  };
  const confirmedAt = row.confirmed_at && instant(row.confirmed_at);
  return confirmedAt && confirmedAt <= asOf
    ? {
        ...base,
        confirmedAt,
        confirmedOn: reportingDay(confirmedAt),
        status: 'confirmed',
      }
    : { ...base, status: 'pending' };
}

function reportingPeriod(
  selection: ReportReadRequest['selection'],
  asOf: string,
) {
  if (!selection) return undefined;
  if (selection.period === 'custom') {
    if (!selection.dates)
      throw new ReportError(
        400,
        'VALIDATION_ERROR',
        'Custom period requires dates.',
      );
    return selection.dates;
  }
  const to = reportingDay(asOf);
  return { from: addDays(to, 1 - Number(selection.period)), to };
}

function normalizeExactPairs(pairs: unknown): readonly AuthorizedPair[] {
  if (!Array.isArray(pairs)) {
    throw new ReportError(
      503,
      'ANALYTICS_UNAVAILABLE',
      'Reporting authorization is unavailable.',
    );
  }
  if (pairs.length === 0) {
    throw new ReportError(
      403,
      'FORBIDDEN',
      'The requested reporting scope is unavailable.',
    );
  }
  const unique = new Map<string, AuthorizedPair>();
  for (const entry of pairs) {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      Array.isArray(entry) ||
      typeof (entry as Record<string, unknown>).estateId !== 'string' ||
      ((entry as Record<string, unknown>).estateId as string).length === 0 ||
      typeof (entry as Record<string, unknown>).divisionId !== 'string' ||
      ((entry as Record<string, unknown>).divisionId as string).length === 0
    ) {
      throw new ReportError(
        503,
        'ANALYTICS_UNAVAILABLE',
        'Reporting authorization is unavailable.',
      );
    }
    const { estateId, divisionId } = entry as AuthorizedPair;
    unique.set(
      JSON.stringify([estateId, divisionId]),
      Object.freeze({ estateId, divisionId }),
    );
  }
  return Object.freeze(
    [...unique.keys()].sort().map((key) => unique.get(key)!),
  );
}

export type ReportQuery = <T>(
  statement: string,
  values?: unknown[],
) => Promise<T[]>;

export class PostgresAnalyticsReads implements AnalyticsRepository {
  constructor(
    private readonly readOnly: <T>(
      read: (query: ReportQuery) => Promise<T>,
    ) => Promise<T>,
  ) {}

  async readDashboard(
    request: DashboardReadRequest,
  ): Promise<DashboardDataset> {
    const dataset = await this.readReports({
      scope: request.scope,
      version: request.version,
      selection: request.period
        ? { period: 'custom', dates: request.period }
        : undefined,
    });
    const period = request.period;
    return {
      snapshot: dataset.snapshot,
      observations: period
        ? dataset.observations.filter((row) => within(row.observedOn, period))
        : dataset.observations,
      diagnoses: period
        ? dataset.diagnoses.filter(
            (row) =>
              row.status === 'confirmed' && within(row.confirmedOn, period),
          )
        : dataset.diagnoses,
    };
  }

  async readReports(request: ReportReadRequest): Promise<ReportDataset> {
    assertLocalPractice();
    const scope = request.scope;
    if (scope?.kind === 'fixture-only') {
      throw new ReportError(
        403,
        'FORBIDDEN',
        'Fixture scope is unavailable in PostgreSQL mode.',
      );
    }
    if (scope?.kind === 'exact-dashboard') {
      if (
        typeof scope.workspaceId !== 'string' ||
        scope.workspaceId.length === 0
      ) {
        throw new ReportError(
          503,
          'ANALYTICS_UNAVAILABLE',
          'Reporting authorization is unavailable.',
        );
      }
      normalizeExactPairs(scope.pairs);
    } else if (
      scope?.kind !== 'local-practice-postgres' &&
      (scope?.kind !== 'authorized' ||
        !Array.isArray(scope.estateIds) ||
        (scope.divisionIds !== undefined && !Array.isArray(scope.divisionIds)))
    ) {
      throw new ReportError(
        403,
        'FORBIDDEN',
        'Trusted PostgreSQL scope is required.',
      );
    }
    try {
      return await this.readOnly((query) => this.load(query, request));
    } catch (error) {
      if (error instanceof ReportError) throw error;
      throw new ReportError(
        503,
        'ANALYTICS_UNAVAILABLE',
        'The local Analytics database report is unavailable.',
      );
    }
  }

  private async load(
    query: ReportQuery,
    { scope, version, selection }: ReportReadRequest,
  ): Promise<ReportDataset> {
    const [row] = await query<SnapshotRow>(SNAPSHOT_SQL);
    if (!row?.demo)
      throw new ReportError(
        503,
        'ANALYTICS_UNAVAILABLE',
        'The local synthetic report publication is unavailable.',
      );
    if (version !== undefined && version !== row.source_version) {
      throw new ReportError(
        409,
        'SNAPSHOT_EXPIRED',
        'Requested practice dataset version is unavailable.',
      );
    }

    const asOf = instant(row.as_of);
    const period = reportingPeriod(selection, asOf);
    let divisions: Division[];
    let estates: Estate[];
    if (scope.kind === 'exact-dashboard') {
      const exactPairs = normalizeExactPairs(scope.pairs);
      divisions = await query<Division>(EXACT_PAIR_DIVISIONS_SQL, [
        exactPairs.map((pair) => pair.estateId),
        exactPairs.map((pair) => pair.divisionId),
      ]);
      const visibleEstateIds = [
        ...new Set(divisions.map((item) => item.estateId)),
      ];
      estates =
        visibleEstateIds.length === 0
          ? []
          : await query<Estate>(ESTATES_SQL, [visibleEstateIds]);
      validateExactPairs(exactPairs, { estates, divisions });
    } else {
      const estateIds = scope.kind === 'authorized' ? scope.estateIds : null;
      const divisionIds =
        scope.kind === 'authorized' ? (scope.divisionIds ?? null) : null;
      divisions = await query<Division>(DIVISIONS_SQL, [
        estateIds,
        divisionIds,
      ]);
      const visibleEstateIds =
        divisionIds === null
          ? estateIds
          : [...new Set(divisions.map((item) => item.estateId))];
      estates = await query<Estate>(ESTATES_SQL, [visibleEstateIds]);
    }
    const catalog = await query<DiseaseCatalogEntry>(CATALOG_SQL, [asOf]);
    const selected = divisions
      .filter(
        (division) =>
          (!selection?.estateId || division.estateId === selection.estateId) &&
          (!selection?.divisionId || division.id === selection.divisionId),
      )
      .map((item) => item.id);
    const sourceObservations = await query<ObservationRow>(OBSERVATIONS_SQL, [
      selected,
      asOf,
      period?.from ?? null,
      period?.to ?? null,
    ]);
    const mapped = sourceObservations.map(mapObservation);
    const observations = mapped.map(([observation]) => observation);
    const reviewHistory = mapped.map(([, history]) => history);
    const referralRows = await query<ReferralRow>(REFERRALS_SQL, [
      observations.map((item) => item.id),
      asOf,
    ]);
    const referrals = referralRows.map((item) => ({
      id: item.id,
      observationId: item.observationId,
      caseId: item.caseId,
      awaitingDiagnosis: item.awaitingDiagnosis ?? false,
      referredOn: reportingDay(instant(item.referred_at)),
    }));
    const caseRecords: Case[] = referralRows.flatMap((item) => {
      if (item.caseId === null) return [];
      const status = CASE_STATUSES.find(
        (candidate) => candidate === item.caseStatus,
      );
      if (!status || item.caseLinkedAt === null) {
        throw new Error('Invalid database case state.');
      }
      return [
        {
          id: item.caseId,
          referralId: item.id,
          linkedAt: instant(item.caseLinkedAt),
          status,
        },
      ];
    });
    const cases = caseRecords.map((item) => item.id);
    const diagnoses = (
      await query<DiagnosisRow>(DIAGNOSES_SQL, [cases, asOf])
    ).map((item) => mapDiagnosis(item, asOf));

    const practice = scope.kind === 'local-practice-postgres';
    const freshness = practice
      ? await query<FreshnessRow>(FRESHNESS_SQL, [row.id])
      : [];
    const checks = new Set(
      freshness.map((item) => item.checked_at && instant(item.checked_at)),
    );
    if (checks.size > 1)
      throw new Error(
        'Publication contains inconsistent freshness check times.',
      );
    const sources = freshness.map((item) => ({
      id: item.id,
      name: item.name,
      frequency: item.frequency,
      updatedAt: item.updated_at && instant(item.updated_at),
      expectedDueAt: item.expected_due_at && instant(item.expected_due_at),
    }));
    const dataset = {
      snapshot: {
        version: row.source_version,
        asOf,
        demo: row.demo,
        lastFullRefreshAt: practice ? instant(row.published_at) : null,
        checkedAt: [...checks][0] ?? null,
      },
      estates,
      divisions,
      catalog,
      observations,
      diagnoses,
      referrals,
      cases: caseRecords,
      reviewHistory,
      sources,
      refreshSchedule:
        practice &&
        row.schedule_frequency &&
        row.schedule_local_time &&
        row.schedule_timezone
          ? {
              frequency: row.schedule_frequency,
              localTime: row.schedule_local_time.slice(0, 5),
              timezone: row.schedule_timezone,
            }
          : null,
    } satisfies ReportDataset;
    // The cursor can continue only over identical report inputs, not a historical version label.
    return {
      ...dataset,
      cursorRevision: createHash('sha256')
        .update(JSON.stringify(dataset))
        .digest('hex'),
    };
  }
}
