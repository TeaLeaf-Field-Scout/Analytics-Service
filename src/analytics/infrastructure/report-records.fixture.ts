import type {
  ReportDiagnosis,
  ReportObservation,
  ReportReferral,
  ReviewEvent,
  SourceFreshness,
} from '../application/analytics.repository.js';
import { addDays, REPORT_TIMEZONE } from '../domain/reporting.js';
import {
  practiceDiagnoses,
  practiceDiseaseCatalog,
  practiceObservations,
  practiceReferrals,
} from './analytics-records.fixture.js';

// Synthetic classifications and workflow history, keyed by the original observation ID.
const suspectedDiseaseIds = practiceDiseaseCatalog.map(({ id }) => id);
export const reportObservations: readonly ReportObservation[] = Object.freeze(
  practiceObservations.map((row, index) =>
    Object.freeze({
      ...row,
      capturedAt: row.observedOn + 'T06:30:00Z',
      suspectedDiseaseId:
        suspectedDiseaseIds[(index + 1) % suspectedDiseaseIds.length],
    }),
  ),
);

export const reportDiagnoses: readonly ReportDiagnosis[] = Object.freeze(
  practiceDiagnoses.map((row) =>
    row.status === 'confirmed'
      ? Object.freeze({ ...row, confirmedAt: row.confirmedOn + 'T06:30:00Z' })
      : row,
  ),
);

const caseByReferral: Readonly<Record<string, string>> = {
  'ref-01': 'case-01',
  'ref-02': 'case-07',
  'ref-03': 'case-23',
  'ref-04': 'case-41',
};
export const reportReferrals: readonly ReportReferral[] = Object.freeze(
  practiceReferrals.map((row) =>
    Object.freeze({ ...row, caseId: caseByReferral[row.id] ?? null }),
  ),
);

export const reviewHistory: readonly ReviewEvent[] = Object.freeze(
  practiceObservations.flatMap((row): ReviewEvent[] => {
    const initial = Object.freeze({
      observationId: row.id,
      sequence: 1,
      effectiveOn: row.observedOn,
      status: 'submitted' as const,
      correctionApprovalPending: false,
    });
    if (row.status === 'submitted' && row.id !== 'obs-09') return [initial];
    // Resubmission lineage is represented via lifecycle history + correctionApprovalPending,
    // NOT as a Review status (REV-BASELINE-01).
    const isResubmissionLineage = row.id === 'obs-09';
    const current = Object.freeze({
      ...initial,
      sequence: isResubmissionLineage ? 3 : 2,
      effectiveOn:
        reportReferrals.find((referral) => referral.observationId === row.id)
          ?.referredOn ?? addDays(row.observedOn, isResubmissionLineage ? 2 : 1),
      status: row.status,
      correctionApprovalPending: isResubmissionLineage,
    });
    if (!isResubmissionLineage) return [initial, current];
    return [
      initial,
      Object.freeze({
        ...initial,
        sequence: 2,
        status: 'correction_requested',
        effectiveOn: addDays(row.observedOn, 1),
      }),
      current,
    ];
  }),
);

export const reportSnapshot = Object.freeze({
  version: 'practice-v1',
  demo: true,
  asOf: '2026-10-24T15:00:00Z',
  lastFullRefreshAt: '2026-10-24T15:15:00Z',
  checkedAt: '2026-10-24T18:00:00Z',
});

export const refreshSchedule = Object.freeze({
  frequency: 'Daily',
  localTime: '20:45',
  timezone: REPORT_TIMEZONE,
});

export const sourceFreshness: readonly SourceFreshness[] = Object.freeze([
  Object.freeze({
    id: 'capture',
    name: 'Observation statistics',
    updatedAt: '2026-10-24T14:30:00Z',
    expectedDueAt: '2026-10-25T15:00:00Z',
    frequency: 'Daily',
  }),
  Object.freeze({
    id: 'review',
    name: 'Review decisions',
    updatedAt: '2026-10-22T12:00:00Z',
    expectedDueAt: '2026-10-23T15:00:00Z',
    frequency: 'Daily',
  }),
  Object.freeze({
    id: 'cases',
    name: 'Expert diagnoses',
    updatedAt: null,
    expectedDueAt: null,
    frequency: null,
  }),
]);
