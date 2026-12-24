export const REPORT_TIMEZONE = 'Asia/Colombo';
const DAY = 86_400_000;
const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: REPORT_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export const REVIEW_STATUSES = [
  'submitted',
  'resubmitted',
  'in_review',
  'verified',
  'flagged',
  'correction_requested',
  'referred',
] as const;

export type Granularity = 'day' | 'week' | 'month';
export interface DateRange {
  readonly from: string;
  readonly to: string;
}

export function reportingDay(instant: string): string {
  return dateFormatter.format(new Date(instant));
}

export function addDays(day: string, count: number): string {
  return new Date(Date.parse(day) + count * DAY).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return (Date.parse(to) - Date.parse(from)) / DAY;
}

export function within(day: string, range: DateRange): boolean {
  return day >= range.from && day <= range.to;
}

export function percentage(part: number, total: number): number {
  return total ? (part / total) * 100 : 0;
}

export function openStatus(status: string): boolean {
  return (
    status === 'submitted' || status === 'resubmitted' || status === 'in_review'
  );
}

function bucketEnd(day: string, size: Granularity): string {
  const start = new Date(day);
  if (size === 'day') return day;
  if (size === 'week') return addDays(day, (7 - start.getUTCDay()) % 7);
  start.setUTCMonth(start.getUTCMonth() + 1, 0);
  return start.toISOString().slice(0, 10);
}

function windows(range: DateRange, size: Granularity) {
  const buckets: { start: string; end: string; label: string }[] = [];
  const format = new Intl.DateTimeFormat(
    'en-GB',
    size === 'month'
      ? { timeZone: 'UTC', month: 'short', year: 'numeric' }
      : {
          timeZone: 'UTC',
          day: '2-digit',
          month: 'short',
          ...(range.from.slice(0, 4) !== range.to.slice(0, 4)
            ? { year: '2-digit' }
            : {}),
        },
  );
  for (let start = range.from; start <= range.to;) {
    const end = bucketEnd(start, size);
    const clipped = end > range.to ? range.to : end;
    buckets.push({
      start,
      end: clipped,
      label: format.format(new Date(start)),
    });
    if (clipped === range.to) break;
    start = addDays(clipped, 1);
  }
  return buckets;
}

export function bucketPlan(range: DateRange, grouping: Granularity | 'auto') {
  const days = daysBetween(range.from, range.to) + 1;
  const requested =
    grouping === 'auto'
      ? days <= 14
        ? 'day'
        : days <= 62
          ? 'week'
          : 'month'
      : grouping;
  const requestedWindows = windows(range, requested);
  let granularity: Granularity = requested;
  let reason: 'none' | 'daily-limit' | 'bucket-limit' = 'none';
  if (granularity === 'day' && days > 92) {
    granularity = 'week';
    reason = 'daily-limit';
  }
  let buckets =
    granularity === requested ? requestedWindows : windows(range, granularity);
  if (granularity === 'week' && buckets.length > 120) {
    granularity = 'month';
    reason = reason === 'none' ? 'bucket-limit' : reason;
    buckets = windows(range, granularity);
  }
  if (buckets.length > 120 && reason === 'none') reason = 'bucket-limit';
  return {
    plan: {
      requested,
      granularity,
      reason,
      requestedCount: requestedWindows.length,
      count: buckets.length,
      chartable: buckets.length <= 120,
    },
    buckets,
  };
}
