type ColumnType = 'text' | 'boolean' | 'integer' | 'timestamptz' | 'time';
type Column = { type: ColumnType; nullable?: boolean; primary?: boolean };
interface ForeignKey {
  columns: string[];
  target: string;
  referenced: string[];
}
interface PracticeTable {
  schema: string;
  name: string;
  columns: Record<string, Column>;
  checks?: string[];
  uniques?: string[][];
  foreignKeys?: ForeignKey[];
  indexes?: string[][];
}

export const SOURCE = 'analytics_source';
export const REPORTING = 'analytics_reporting';
export const IDENTITY = 'analytics_identity';
export const CONTROL = 'analytics_migration';

const text = { type: 'text' } as const;
const time = { type: 'timestamptz' } as const;
const integer = { type: 'integer' } as const;
const bool = { type: 'boolean' } as const;
const id = { ...text, primary: true };
const seq = { ...integer, primary: true };
const optionalText = { ...text, nullable: true };
const optionalTime = { ...time, nullable: true };
const fk = (column: string, target: string): ForeignKey => ({
  columns: [column],
  target,
  referenced: ['id'],
});
const reviewStatuses =
  "('submitted','resubmitted','in_review','verified','flagged','correction_requested','referred')";

// Published migration v1 input. Keep immutable and append a new version for future DDL.
export const practiceTables: readonly PracticeTable[] = [
  { schema: IDENTITY, name: 'users', columns: { id, active: bool } },
  {
    schema: SOURCE,
    name: 'estates',
    columns: { id, name: text },
    checks: ["btrim(name) <> ''"],
  },
  {
    schema: SOURCE,
    name: 'divisions',
    columns: { id, estate_id: text, name: text },
    foreignKeys: [fk('estate_id', 'estates')],
    uniques: [['estate_id', 'id']],
    checks: ["btrim(name) <> ''"],
  },
  {
    schema: IDENTITY,
    name: 'estate_access_grants',
    columns: {
      id,
      user_id: text,
      estate_id: text,
      division_id: optionalText,
      starts_at: time,
      ends_at: optionalTime,
      revoked_at: optionalTime,
    },
    foreignKeys: [
      fk('user_id', 'users'),
      fk('estate_id', 'estates'),
      {
        columns: ['estate_id', 'division_id'],
        target: 'divisions',
        referenced: ['estate_id', 'id'],
      },
    ],
    checks: ['ends_at IS NULL OR ends_at > starts_at'],
    indexes: [
      ['user_id', 'starts_at'],
      ['estate_id', 'division_id'],
    ],
  },
  {
    schema: SOURCE,
    name: 'diseases',
    columns: { id, code: text },
    uniques: [['code']],
    checks: ["btrim(code) <> ''"],
  },
  {
    schema: SOURCE,
    name: 'disease_versions',
    columns: {
      disease_id: id,
      version: seq,
      display_name: text,
      effective_from: time,
      effective_to: optionalTime,
      active: bool,
      sort_order: { ...integer, nullable: true },
    },
    foreignKeys: [fk('disease_id', 'diseases')],
    uniques: [['disease_id', 'effective_from']],
    checks: [
      "version > 0 AND btrim(display_name) <> ''",
      'effective_to IS NULL OR effective_to > effective_from',
      'sort_order IS NULL OR sort_order >= 0',
    ],
  },
  {
    schema: SOURCE,
    name: 'observations',
    columns: {
      id,
      division_id: text,
      captured_at: time,
      suspected_disease_id: optionalText,
      reportable: bool,
    },
    foreignKeys: [
      fk('division_id', 'divisions'),
      fk('suspected_disease_id', 'diseases'),
    ],
    indexes: [['division_id', 'captured_at', 'id'], ['suspected_disease_id']],
  },
  {
    schema: SOURCE,
    name: 'observation_review_history',
    columns: {
      observation_id: id,
      sequence_no: seq,
      effective_at: time,
      status: text,
      correction_approval_pending: bool,
    },
    foreignKeys: [fk('observation_id', 'observations')],
    checks: ['sequence_no > 0', 'status IN ' + reviewStatuses],
    indexes: [['observation_id', 'effective_at', 'sequence_no']],
  },
  {
    schema: SOURCE,
    name: 'expert_referrals',
    columns: {
      id,
      observation_id: text,
      referred_at: time,
      withdrawn_at: optionalTime,
    },
    foreignKeys: [fk('observation_id', 'observations')],
    indexes: [['observation_id', 'referred_at']],
    checks: ['withdrawn_at IS NULL OR withdrawn_at >= referred_at'],
  },
  {
    schema: SOURCE,
    name: 'cases',
    columns: { id, referral_id: text, linked_at: time, status: text },
    foreignKeys: [fk('referral_id', 'expert_referrals')],
    uniques: [['referral_id']],
    checks: ["status IN ('awaiting_diagnosis','diagnosed','closed')"],
  },
  {
    schema: SOURCE,
    name: 'diagnoses',
    columns: {
      id,
      case_id: text,
      disease_id: text,
      recorded_at: time,
      confirmed_at: optionalTime,
      invalidated_at: optionalTime,
    },
    foreignKeys: [fk('case_id', 'cases'), fk('disease_id', 'diseases')],
    indexes: [
      ['confirmed_at', 'id'],
      ['case_id', 'confirmed_at'],
      ['disease_id'],
    ],
    checks: [
      'confirmed_at IS NULL OR confirmed_at >= recorded_at',
      'invalidated_at IS NULL OR invalidated_at >= coalesce(confirmed_at, recorded_at)',
    ],
  },
  {
    schema: REPORTING,
    name: 'report_datasets',
    columns: {
      id,
      name: text,
      frequency: optionalText,
      grace_minutes: { ...integer, nullable: true },
    },
    checks: [
      "btrim(name) <> ''",
      'grace_minutes IS NULL OR grace_minutes >= 0',
    ],
  },
  {
    schema: REPORTING,
    name: 'report_snapshots',
    columns: {
      id,
      source_version: text,
      as_of: time,
      published_at: time,
      demo: bool,
      schedule_frequency: optionalText,
      schedule_local_time: { type: 'time', nullable: true },
      schedule_timezone: optionalText,
      retained_artifact_key: optionalText,
      retained_until: optionalTime,
    },
    uniques: [['source_version']],
    indexes: [['published_at', 'id']],
    checks: [
      'as_of <= published_at',
      "btrim(source_version) <> ''",
      '(schedule_frequency IS NULL AND schedule_local_time IS NULL AND schedule_timezone IS NULL) OR (schedule_frequency IS NOT NULL AND schedule_local_time IS NOT NULL AND schedule_timezone IS NOT NULL)',
      '(retained_artifact_key IS NULL AND retained_until IS NULL) OR (retained_artifact_key IS NOT NULL AND retained_until IS NOT NULL AND retained_until > published_at)',
    ],
  },
  {
    schema: REPORTING,
    name: 'report_snapshot_datasets',
    columns: {
      snapshot_id: id,
      dataset_id: id,
      updated_at: optionalTime,
      checked_at: optionalTime,
      expected_due_at: optionalTime,
      source_watermark: optionalText,
    },
    foreignKeys: [
      fk('snapshot_id', 'report_snapshots'),
      fk('dataset_id', 'report_datasets'),
    ],
    indexes: [['dataset_id', 'snapshot_id']],
    checks: [
      'updated_at IS NULL OR checked_at IS NULL OR updated_at <= checked_at',
      'updated_at IS NULL OR expected_due_at IS NULL OR expected_due_at >= updated_at',
    ],
  },
];

export const readableTables = practiceTables.filter(
  (table) => table.schema !== IDENTITY,
);
export const tablePath = (table: PracticeTable) =>
  table.schema + '.' + table.name;

export function tableConstraints(table: PracticeTable) {
  const nonblankKeys = Object.entries(table.columns)
    .filter(([, col]) => col.primary && col.type === 'text')
    .map(([name]) => 'btrim(' + name + ") <> ''");
  return {
    checks: [...nonblankKeys, ...(table.checks ?? [])].map((expression, i) => ({
      name: table.name + '_ck_' + (i + 1),
      expression,
    })),
    uniques: (table.uniques ?? []).map((columns, i) => ({
      name: table.name + '_uq_' + (i + 1),
      columns,
    })),
    indices: (table.indexes ?? []).map((columns, i) => ({
      name: table.name + '_ix_' + (i + 1),
      columns,
    })),
    foreignKeys: (table.foreignKeys ?? []).map((item, i) => ({
      ...item,
      name: table.name + '_fk_' + (i + 1),
    })),
  };
}
