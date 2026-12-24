import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgSchema,
  primaryKey,
  text,
  time,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';

// Mirrors the published TypeORM v1 schema. Declarations never execute DDL.
const identity = pgSchema('analytics_identity');
const source = pgSchema('analytics_source');
const reporting = pgSchema('analytics_reporting');

export const users = identity.table(
  'users',
  {
    id: text('id').notNull(),
    active: boolean('active').notNull(),
  },
  (t) => [
    primaryKey({ name: 'users_pkey', columns: [t.id] }),
    check('users_ck_1', sql`btrim(id) <> ''`),
  ],
);

export const estates = source.table(
  'estates',
  {
    id: text('id').notNull(),
    name: text('name').notNull(),
  },
  (t) => [
    primaryKey({ name: 'estates_pkey', columns: [t.id] }),
    check('estates_ck_1', sql`btrim(id) <> ''`),
    check('estates_ck_2', sql`btrim(name) <> ''`),
  ],
);

export const divisions = source.table(
  'divisions',
  {
    id: text('id').notNull(),
    estateId: text('estate_id').notNull(),
    name: text('name').notNull(),
  },
  (t) => [
    primaryKey({ name: 'divisions_pkey', columns: [t.id] }),
    unique('divisions_uq_1').on(t.estateId, t.id),
    foreignKey({
      name: 'divisions_fk_1',
      columns: [t.estateId],
      foreignColumns: [estates.id],
    })
      .onUpdate('restrict')
      .onDelete('restrict'),
    check('divisions_ck_1', sql`btrim(id) <> ''`),
    check('divisions_ck_2', sql`btrim(name) <> ''`),
  ],
);

export const estateAccessGrants = identity.table(
  'estate_access_grants',
  {
    id: text('id').notNull(),
    userId: text('user_id').notNull(),
    estateId: text('estate_id').notNull(),
    divisionId: text('division_id'),
    startsAt: timestamp('starts_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true, mode: 'string' }),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'string' }),
  },
  (t) => [
    primaryKey({ name: 'estate_access_grants_pkey', columns: [t.id] }),
    foreignKey({
      name: 'estate_access_grants_fk_1',
      columns: [t.userId],
      foreignColumns: [users.id],
    })
      .onUpdate('restrict')
      .onDelete('restrict'),
    foreignKey({
      name: 'estate_access_grants_fk_2',
      columns: [t.estateId],
      foreignColumns: [estates.id],
    })
      .onUpdate('restrict')
      .onDelete('restrict'),
    foreignKey({
      name: 'estate_access_grants_fk_3',
      columns: [t.estateId, t.divisionId],
      foreignColumns: [divisions.estateId, divisions.id],
    })
      .onUpdate('restrict')
      .onDelete('restrict'),
    check('estate_access_grants_ck_1', sql`btrim(id) <> ''`),
    check(
      'estate_access_grants_ck_2',
      sql`ends_at IS NULL OR ends_at > starts_at`,
    ),
    index('estate_access_grants_ix_1').on(t.userId, t.startsAt),
    index('estate_access_grants_ix_2').on(t.estateId, t.divisionId),
  ],
);

export const diseases = source.table(
  'diseases',
  {
    id: text('id').notNull(),
    code: text('code').notNull(),
  },
  (t) => [
    primaryKey({ name: 'diseases_pkey', columns: [t.id] }),
    unique('diseases_uq_1').on(t.code),
    check('diseases_ck_1', sql`btrim(id) <> ''`),
    check('diseases_ck_2', sql`btrim(code) <> ''`),
  ],
);

export const diseaseVersions = source.table(
  'disease_versions',
  {
    diseaseId: text('disease_id').notNull(),
    version: integer('version').notNull(),
    displayName: text('display_name').notNull(),
    effectiveFrom: timestamp('effective_from', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    effectiveTo: timestamp('effective_to', {
      withTimezone: true,
      mode: 'string',
    }),
    active: boolean('active').notNull(),
    sortOrder: integer('sort_order'),
  },
  (t) => [
    primaryKey({
      name: 'disease_versions_pkey',
      columns: [t.diseaseId, t.version],
    }),
    unique('disease_versions_uq_1').on(t.diseaseId, t.effectiveFrom),
    foreignKey({
      name: 'disease_versions_fk_1',
      columns: [t.diseaseId],
      foreignColumns: [diseases.id],
    })
      .onUpdate('restrict')
      .onDelete('restrict'),
    check('disease_versions_ck_1', sql`btrim(disease_id) <> ''`),
    check(
      'disease_versions_ck_2',
      sql`version > 0 AND btrim(display_name) <> ''`,
    ),
    check(
      'disease_versions_ck_3',
      sql`effective_to IS NULL OR effective_to > effective_from`,
    ),
    check('disease_versions_ck_4', sql`sort_order IS NULL OR sort_order >= 0`),
  ],
);

export const observations = source.table(
  'observations',
  {
    id: text('id').notNull(),
    divisionId: text('division_id').notNull(),
    capturedAt: timestamp('captured_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    suspectedDiseaseId: text('suspected_disease_id'),
    reportable: boolean('reportable').notNull(),
  },
  (t) => [
    primaryKey({ name: 'observations_pkey', columns: [t.id] }),
    foreignKey({
      name: 'observations_fk_1',
      columns: [t.divisionId],
      foreignColumns: [divisions.id],
    })
      .onUpdate('restrict')
      .onDelete('restrict'),
    foreignKey({
      name: 'observations_fk_2',
      columns: [t.suspectedDiseaseId],
      foreignColumns: [diseases.id],
    })
      .onUpdate('restrict')
      .onDelete('restrict'),
    check('observations_ck_1', sql`btrim(id) <> ''`),
    index('observations_ix_1').on(t.divisionId, t.capturedAt, t.id),
    index('observations_ix_2').on(t.suspectedDiseaseId),
  ],
);

export const observationReviewHistory = source.table(
  'observation_review_history',
  {
    observationId: text('observation_id').notNull(),
    sequenceNo: integer('sequence_no').notNull(),
    effectiveAt: timestamp('effective_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    status: text('status').notNull(),
    correctionApprovalPending: boolean('correction_approval_pending').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'observation_review_history_pkey',
      columns: [t.observationId, t.sequenceNo],
    }),
    foreignKey({
      name: 'observation_review_history_fk_1',
      columns: [t.observationId],
      foreignColumns: [observations.id],
    })
      .onUpdate('restrict')
      .onDelete('restrict'),
    check('observation_review_history_ck_1', sql`btrim(observation_id) <> ''`),
    check('observation_review_history_ck_2', sql`sequence_no > 0`),
    check(
      'observation_review_history_ck_3',
      sql`status IN ('submitted','resubmitted','in_review','verified','flagged','correction_requested','referred')`,
    ),
    index('observation_review_history_ix_1').on(
      t.observationId,
      t.effectiveAt,
      t.sequenceNo,
    ),
  ],
);

export const expertReferrals = source.table(
  'expert_referrals',
  {
    id: text('id').notNull(),
    observationId: text('observation_id').notNull(),
    referredAt: timestamp('referred_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    withdrawnAt: timestamp('withdrawn_at', {
      withTimezone: true,
      mode: 'string',
    }),
  },
  (t) => [
    primaryKey({ name: 'expert_referrals_pkey', columns: [t.id] }),
    foreignKey({
      name: 'expert_referrals_fk_1',
      columns: [t.observationId],
      foreignColumns: [observations.id],
    })
      .onUpdate('restrict')
      .onDelete('restrict'),
    check('expert_referrals_ck_1', sql`btrim(id) <> ''`),
    check(
      'expert_referrals_ck_2',
      sql`withdrawn_at IS NULL OR withdrawn_at >= referred_at`,
    ),
    index('expert_referrals_ix_1').on(t.observationId, t.referredAt),
  ],
);

export const cases = source.table(
  'cases',
  {
    id: text('id').notNull(),
    referralId: text('referral_id').notNull(),
    linkedAt: timestamp('linked_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    status: text('status').notNull(),
  },
  (t) => [
    primaryKey({ name: 'cases_pkey', columns: [t.id] }),
    unique('cases_uq_1').on(t.referralId),
    foreignKey({
      name: 'cases_fk_1',
      columns: [t.referralId],
      foreignColumns: [expertReferrals.id],
    })
      .onUpdate('restrict')
      .onDelete('restrict'),
    check('cases_ck_1', sql`btrim(id) <> ''`),
    check(
      'cases_ck_2',
      sql`status IN ('awaiting_diagnosis','diagnosed','closed')`,
    ),
  ],
);

export const diagnoses = source.table(
  'diagnoses',
  {
    id: text('id').notNull(),
    caseId: text('case_id').notNull(),
    diseaseId: text('disease_id').notNull(),
    recordedAt: timestamp('recorded_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    confirmedAt: timestamp('confirmed_at', {
      withTimezone: true,
      mode: 'string',
    }),
    invalidatedAt: timestamp('invalidated_at', {
      withTimezone: true,
      mode: 'string',
    }),
  },
  (t) => [
    primaryKey({ name: 'diagnoses_pkey', columns: [t.id] }),
    foreignKey({
      name: 'diagnoses_fk_1',
      columns: [t.caseId],
      foreignColumns: [cases.id],
    })
      .onUpdate('restrict')
      .onDelete('restrict'),
    foreignKey({
      name: 'diagnoses_fk_2',
      columns: [t.diseaseId],
      foreignColumns: [diseases.id],
    })
      .onUpdate('restrict')
      .onDelete('restrict'),
    check('diagnoses_ck_1', sql`btrim(id) <> ''`),
    check(
      'diagnoses_ck_2',
      sql`confirmed_at IS NULL OR confirmed_at >= recorded_at`,
    ),
    check(
      'diagnoses_ck_3',
      sql`invalidated_at IS NULL OR invalidated_at >= coalesce(confirmed_at, recorded_at)`,
    ),
    index('diagnoses_ix_1').on(t.confirmedAt, t.id),
    index('diagnoses_ix_2').on(t.caseId, t.confirmedAt),
    index('diagnoses_ix_3').on(t.diseaseId),
  ],
);

export const reportDatasets = reporting.table(
  'report_datasets',
  {
    id: text('id').notNull(),
    name: text('name').notNull(),
    frequency: text('frequency'),
    graceMinutes: integer('grace_minutes'),
  },
  (t) => [
    primaryKey({ name: 'report_datasets_pkey', columns: [t.id] }),
    check('report_datasets_ck_1', sql`btrim(id) <> ''`),
    check('report_datasets_ck_2', sql`btrim(name) <> ''`),
    check(
      'report_datasets_ck_3',
      sql`grace_minutes IS NULL OR grace_minutes >= 0`,
    ),
  ],
);

export const reportSnapshots = reporting.table(
  'report_snapshots',
  {
    id: text('id').notNull(),
    sourceVersion: text('source_version').notNull(),
    asOf: timestamp('as_of', { withTimezone: true, mode: 'string' }).notNull(),
    publishedAt: timestamp('published_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    demo: boolean('demo').notNull(),
    scheduleFrequency: text('schedule_frequency'),
    scheduleLocalTime: time('schedule_local_time'),
    scheduleTimezone: text('schedule_timezone'),
    retainedArtifactKey: text('retained_artifact_key'),
    retainedUntil: timestamp('retained_until', {
      withTimezone: true,
      mode: 'string',
    }),
  },
  (t) => [
    primaryKey({ name: 'report_snapshots_pkey', columns: [t.id] }),
    unique('report_snapshots_uq_1').on(t.sourceVersion),
    check('report_snapshots_ck_1', sql`btrim(id) <> ''`),
    check('report_snapshots_ck_2', sql`as_of <= published_at`),
    check('report_snapshots_ck_3', sql`btrim(source_version) <> ''`),
    check(
      'report_snapshots_ck_4',
      sql`(schedule_frequency IS NULL AND schedule_local_time IS NULL AND schedule_timezone IS NULL) OR (schedule_frequency IS NOT NULL AND schedule_local_time IS NOT NULL AND schedule_timezone IS NOT NULL)`,
    ),
    check(
      'report_snapshots_ck_5',
      sql`(retained_artifact_key IS NULL AND retained_until IS NULL) OR (retained_artifact_key IS NOT NULL AND retained_until IS NOT NULL AND retained_until > published_at)`,
    ),
    index('report_snapshots_ix_1').on(t.publishedAt, t.id),
  ],
);

export const reportSnapshotDatasets = reporting.table(
  'report_snapshot_datasets',
  {
    snapshotId: text('snapshot_id').notNull(),
    datasetId: text('dataset_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }),
    checkedAt: timestamp('checked_at', { withTimezone: true, mode: 'string' }),
    expectedDueAt: timestamp('expected_due_at', {
      withTimezone: true,
      mode: 'string',
    }),
    sourceWatermark: text('source_watermark'),
  },
  (t) => [
    primaryKey({
      name: 'report_snapshot_datasets_pkey',
      columns: [t.snapshotId, t.datasetId],
    }),
    foreignKey({
      name: 'report_snapshot_datasets_fk_1',
      columns: [t.snapshotId],
      foreignColumns: [reportSnapshots.id],
    })
      .onUpdate('restrict')
      .onDelete('restrict'),
    foreignKey({
      name: 'report_snapshot_datasets_fk_2',
      columns: [t.datasetId],
      foreignColumns: [reportDatasets.id],
    })
      .onUpdate('restrict')
      .onDelete('restrict'),
    check('report_snapshot_datasets_ck_1', sql`btrim(snapshot_id) <> ''`),
    check('report_snapshot_datasets_ck_2', sql`btrim(dataset_id) <> ''`),
    check(
      'report_snapshot_datasets_ck_3',
      sql`updated_at IS NULL OR checked_at IS NULL OR updated_at <= checked_at`,
    ),
    check(
      'report_snapshot_datasets_ck_4',
      sql`updated_at IS NULL OR expected_due_at IS NULL OR expected_due_at >= updated_at`,
    ),
    index('report_snapshot_datasets_ix_1').on(t.datasetId, t.snapshotId),
  ],
);

export const drizzleSchema = {
  users,
  estates,
  divisions,
  estateAccessGrants,
  diseases,
  diseaseVersions,
  observations,
  observationReviewHistory,
  expertReferrals,
  cases,
  diagnoses,
  reportDatasets,
  reportSnapshots,
  reportSnapshotDatasets,
};

export type ObservationRow = typeof observations.$inferSelect;
