import { addDays, daysBetween, REVIEW_STATUSES } from '../domain/reporting.js';
import type { DateRange, Granularity } from '../domain/reporting.js';
import type { ObservationReviewStatus } from '../domain/analytics.models.js';

export const REPORTS = [
  'dashboard',
  'estates',
  'divisions',
  'observations',
  'diseases',
  'suspected-vs-confirmed',
  'bottlenecks',
  'filters',
  'freshness',
] as const;
export type Report = (typeof REPORTS)[number];

export class ReportError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface ReportQueryDto {
  estateId?: string;
  divisionId?: string;
  diseaseId?: string;
  query?: string;
  period: '7' | '30' | '90' | 'custom';
  dates?: DateRange;
  granularity: Granularity | 'auto';
  sort: 'name' | 'totalObservations' | 'awaitingReview' | 'verified';
  direction: 'asc' | 'desc';
  statuses: ObservationReviewStatus[];
  measure: 'suspected' | 'confirmed' | 'both';
  limit: number;
  cursor?: string;
  version?: string;
}

const base = [
  'estateId',
  'divisionId',
  'period',
  'from',
  'to',
  'diseaseId',
  'query',
  'version',
];
const specific: Record<Report, readonly string[]> = {
  dashboard: ['granularity'],
  estates: ['sort', 'direction'],
  divisions: ['sort', 'direction'],
  observations: ['granularity'],
  diseases: [],
  'suspected-vs-confirmed': ['granularity', 'limit', 'cursor'],
  bottlenecks: ['limit', 'cursor'],
  filters: ['statuses', 'measure'],
  freshness: [],
};

function invalid(field: string): never {
  throw new ReportError(
    400,
    'VALIDATION_ERROR',
    'Invalid query field: ' + field,
  );
}

function option<const T extends string>(
  value: string | undefined,
  choices: readonly T[],
  field: string,
): T {
  if (value === undefined) return choices[0];
  const match = choices.find((choice) => choice === value);
  return match ?? invalid(field);
}

function validDate(value: string): boolean {
  const date = new Date(value);
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
  );
}

export function parseReportQuery(
  report: Report,
  raw: Record<string, unknown>,
  options: { opaqueScopeIds?: boolean } = {},
): ReportQueryDto {
  const allowed = new Set(
    report === 'freshness' ? [] : [...base, ...specific[report]],
  );
  const query = new Map<string, string>();
  for (const [key, value] of Object.entries(raw)) {
    if (!allowed.has(key)) invalid('unsupported parameter');
    if (
      typeof value !== 'string' ||
      value.length > (key === 'cursor' ? 2048 : 128)
    )
      invalid(key);
    query.set(key, value);
  }
  const get = (name: string) => query.get(name);
  const period = option(get('period'), ['30', '7', '90', 'custom'], 'period');
  const from = get('from');
  const to = get('to');
  let dates: DateRange | undefined;
  if (period === 'custom') {
    if (!from || !validDate(from)) invalid('from');
    if (!to || !validDate(to) || to < from || daysBetween(from, to) >= 3660)
      invalid('to');
    dates = { from, to };
  } else if (from !== undefined || to !== undefined) invalid('from/to');

  const statuses = get('statuses');
  const list =
    statuses === undefined
      ? [...REVIEW_STATUSES]
      : statuses === ''
        ? []
        : statuses.split(',');
  if (
    new Set(list).size !== list.length ||
    list.some((s) => !REVIEW_STATUSES.some((value) => value === s))
  )
    invalid('statuses');
  const limit = get('limit') ?? '50';
  if (!/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > 100)
    invalid('limit');
  const search = get('query')?.trim();
  if (search && search.length > 100) invalid('query');
  for (const key of [
    'estateId',
    'divisionId',
    'diseaseId',
    'cursor',
    'version',
  ]) {
    const value = get(key);
    const isOpaqueScopeId = options.opaqueScopeIds && (key === 'estateId' || key === 'divisionId');
    if (value !== undefined && (!value || (!isOpaqueScopeId && value.trim() !== value))) invalid(key);
  }
  return {
    estateId: get('estateId'),
    divisionId: get('divisionId'),
    diseaseId: get('diseaseId'),
    query: search,
    period,
    dates,
    version: get('version'),
    granularity: option(
      get('granularity'),
      ['auto', 'day', 'week', 'month'],
      'granularity',
    ),
    sort: option(
      get('sort'),
      report === 'estates'
        ? ['name', 'totalObservations', 'awaitingReview', 'verified']
        : ['name', 'totalObservations', 'awaitingReview'],
      'sort',
    ),
    direction: option(get('direction'), ['asc', 'desc'], 'direction'),
    statuses: list as ObservationReviewStatus[],
    measure: option(
      get('measure'),
      ['suspected', 'confirmed', 'both'],
      'measure',
    ),
    limit: Number(limit),
    cursor: get('cursor'),
  };
}

export function resolvePeriod(
  query: ReportQueryDto,
  snapshotDay: string,
): DateRange {
  return (
    query.dates ?? {
      from: addDays(snapshotDay, 1 - Number(query.period)),
      to: snapshotDay,
    }
  );
}
