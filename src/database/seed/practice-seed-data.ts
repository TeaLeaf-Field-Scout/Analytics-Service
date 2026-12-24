import {
  practiceDiseaseCatalog,
  practiceDivisions,
  practiceEstates,
  practiceObservations,
} from '../../analytics/infrastructure/analytics-records.fixture.js';
import {
  refreshSchedule,
  reportDiagnoses,
  reportObservations,
  reportReferrals,
  reportSnapshot,
  reviewHistory,
  sourceFreshness,
} from '../../analytics/infrastructure/report-records.fixture.js';
import {
  REVIEW_STATUSES,
  reportingDay,
} from '../../analytics/domain/reporting.js';
import { practiceTables, tablePath } from '../schema/practice-schema-v1.js';

export type SeedRow = Record<string, string | number | boolean | null>;
export type SeedData = Record<string, SeedRow[]>;
export class SeedError extends Error {}

const noon = (day: string) => day + 'T06:30:00Z';

export function buildPracticeSeed(): SeedData {
  const confirmedCases = new Set<string>();
  const referralCases = new Map(
    reportReferrals.map(({ id, caseId }) => [id, caseId]),
  );
  const diagnoses = reportDiagnoses.map((row) => {
    const caseId = referralCases.get(row.referralId);
    if (!caseId) throw new SeedError('Fixture diagnosis lacks a linked case.');
    if (row.status === 'confirmed') confirmedCases.add(caseId);
    return {
      id: row.id,
      case_id: caseId,
      disease_id: row.diseaseId,
      recorded_at: noon(row.recordedOn),
      confirmed_at: row.status === 'confirmed' ? row.confirmedAt : null,
      invalidated_at: null,
    };
  });
  const catalogStart = reportObservations
    .map(({ capturedAt }) => capturedAt)
    .sort()[0];
  const seed: SeedData = {
    users: [],
    estate_access_grants: [],
    estates: practiceEstates.map((row) => ({ ...row })),
    divisions: practiceDivisions.map((row) => ({
      id: row.id,
      estate_id: row.estateId,
      name: row.name,
    })),
    diseases: practiceDiseaseCatalog.map(({ id }) => ({ id, code: id })),
    disease_versions: practiceDiseaseCatalog.map(
      ({ id, name }, sort_order) => ({
        disease_id: id,
        version: 1,
        display_name: name,
        effective_from: catalogStart,
        effective_to: null,
        active: true,
        sort_order,
      }),
    ),
    observations: reportObservations.map((row) => ({
      id: row.id,
      division_id: row.divisionId,
      captured_at: row.capturedAt,
      suspected_disease_id: row.suspectedDiseaseId,
      reportable: true,
    })),
    observation_review_history: reviewHistory.map((row) => ({
      observation_id: row.observationId,
      sequence_no: row.sequence,
      effective_at: noon(row.effectiveOn),
      status: row.status,
      correction_approval_pending: row.correctionApprovalPending,
    })),
    expert_referrals: reportReferrals.map((row) => ({
      id: row.id,
      observation_id: row.observationId,
      referred_at: noon(row.referredOn),
      withdrawn_at: null,
    })),
    cases: reportReferrals.flatMap((row) =>
      row.caseId
        ? [
            {
              id: row.caseId,
              referral_id: row.id,
              linked_at: noon(row.referredOn),
              status: confirmedCases.has(row.caseId)
                ? 'diagnosed'
                : 'awaiting_diagnosis',
            },
          ]
        : [],
    ),
    diagnoses,
    report_datasets: sourceFreshness.map((row) => ({
      id: row.id,
      name: row.name,
      frequency: row.frequency,
      grace_minutes: null,
    })),
    report_snapshots: [
      {
        id: reportSnapshot.version,
        source_version: reportSnapshot.version,
        as_of: reportSnapshot.asOf,
        published_at: reportSnapshot.lastFullRefreshAt,
        demo: reportSnapshot.demo,
        schedule_frequency: refreshSchedule.frequency,
        schedule_local_time: refreshSchedule.localTime + ':00',
        schedule_timezone: refreshSchedule.timezone,
        retained_artifact_key: null,
        retained_until: null,
      },
    ],
    report_snapshot_datasets: sourceFreshness.map((row) => ({
      snapshot_id: reportSnapshot.version,
      dataset_id: row.id,
      updated_at: row.updatedAt,
      checked_at: reportSnapshot.checkedAt,
      expected_due_at: row.expectedDueAt,
      source_watermark: null,
    })),
  };
  validateSeed(seed);
  const originals = new Map(practiceObservations.map((row) => [row.id, row]));
  for (const row of reportObservations) {
    const original = originals.get(row.id);
    const latest = reviewHistory
      .filter(
        (event) =>
          event.observationId === row.id &&
          noon(event.effectiveOn) <= reportSnapshot.asOf,
      )
      .sort(
        (a, b) =>
          b.effectiveOn.localeCompare(a.effectiveOn) || b.sequence - a.sequence,
      )[0];
    if (
      !original ||
      original.divisionId !== row.divisionId ||
      reportingDay(row.capturedAt) !== original.observedOn ||
      !latest ||
      latest.status !== original.status
    ) {
      throw new SeedError(
        'Fixture capture or latest review state does not match its source observation.',
      );
    }
  }
  const baseline = [
    seed.estates.length,
    seed.divisions.length,
    seed.observations.length,
    practiceObservations.filter((row) => row.status === 'verified').length,
    practiceObservations.filter((row) =>
      ['submitted', 'resubmitted', 'in_review'].includes(row.status),
    ).length,
    seed.expert_referrals.length,
    diagnoses.filter((row) => row.confirmed_at !== null).length,
  ];
  if (
    baseline.join(',') !== '2,4,33,5,15,6,2' ||
    originals.size !== reportObservations.length
  ) {
    throw new SeedError(
      'Fixture baseline differs from the approved practice counts.',
    );
  }
  return seed;
}

export function validateSeed(seed: SeedData): void {
  if (Object.keys(seed).length !== practiceTables.length)
    throw new SeedError('Unexpected fixture table inventory.');
  for (const table of practiceTables) {
    const rows = seed[table.name];
    const fields = Object.entries(table.columns);
    const primary = fields.filter(([, c]) => c.primary).map(([name]) => name);
    const keys = new Set<string>();
    if (!rows)
      throw new SeedError('Missing fixture table: ' + tablePath(table));
    for (const row of rows) {
      if (Object.keys(row).length !== fields.length)
        throw new SeedError('Unexpected fixture columns: ' + tablePath(table));
      for (const [key, col] of fields) {
        const value = row[key];
        const valid =
          value === null
            ? col.nullable === true
            : col.type === 'boolean'
              ? typeof value === 'boolean'
              : col.type === 'integer'
                ? typeof value === 'number' && Number.isInteger(value)
                : typeof value === 'string' &&
                  value.trim() !== '' &&
                  (col.type !== 'timestamptz' ||
                    (value.endsWith('Z') &&
                      Number.isFinite(Date.parse(value))));
        if (!valid)
          throw new SeedError(
            'Invalid fixture value for ' + tablePath(table) + '.' + key,
          );
      }
      const key = JSON.stringify(primary.map((field) => row[field]));
      if (keys.has(key))
        throw new SeedError(
          'Duplicate fixture primary key: ' + tablePath(table),
        );
      keys.add(key);
      for (const fk of table.foreignKeys ?? []) {
        if (fk.columns.some((field) => row[field] === null)) continue;
        if (
          !seed[fk.target]?.some((target) =>
            fk.columns.every(
              (field, i) => row[field] === target[fk.referenced[i]],
            ),
          )
        ) {
          throw new SeedError(
            'Missing fixture foreign key target: ' +
              tablePath(table) +
              ' → ' +
              fk.target,
          );
        }
      }
      if (
        table.name === 'observation_review_history' &&
        !REVIEW_STATUSES.some((status) => status === row.status)
      ) {
        throw new SeedError('Invalid fixture review status.');
      }
    }
  }
}
