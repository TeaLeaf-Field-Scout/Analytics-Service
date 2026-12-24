import type {
  Diagnosis,
  DiseaseCatalogEntry,
  Division,
  Estate,
  ExpertReferral,
  Observation,
} from '../domain/analytics.models.js';

// Synthetic practice records with dates expressed as ISO calendar dates.
export const practiceEstates: readonly Estate[] = Object.freeze([
  Object.freeze({ id: 'est-01', name: 'Fern Ridge Estate' }),
  Object.freeze({ id: 'est-02', name: 'Cloud Valley Estate' }),
]);

export const practiceDivisions: readonly Division[] = Object.freeze([
  Object.freeze({ id: 'div-01', estateId: 'est-01', name: 'Upper Slope' }),
  Object.freeze({ id: 'div-02', estateId: 'est-01', name: 'River Bend' }),
  Object.freeze({ id: 'div-03', estateId: 'est-02', name: 'East Terrace' }),
  Object.freeze({ id: 'div-04', estateId: 'est-02', name: 'Lower Ridge' }),
]);

const observations: Observation[] = [
  {
    id: 'obs-01',
    divisionId: 'div-01',
    status: 'submitted',
    observedOn: '2026-10-02',
  },
  {
    id: 'obs-02',
    divisionId: 'div-02',
    status: 'submitted',
    observedOn: '2026-10-02',
  },
  {
    id: 'obs-03',
    divisionId: 'div-03',
    status: 'submitted',
    observedOn: '2026-10-03',
  },
  {
    id: 'obs-04',
    divisionId: 'div-04',
    status: 'submitted',
    observedOn: '2026-10-03',
  },
  {
    id: 'obs-05',
    divisionId: 'div-01',
    status: 'submitted',
    observedOn: '2026-10-04',
  },
  {
    id: 'obs-06',
    divisionId: 'div-02',
    status: 'submitted',
    observedOn: '2026-10-04',
  },
  {
    id: 'obs-07',
    divisionId: 'div-03',
    status: 'submitted',
    observedOn: '2026-10-05',
  },
  {
    id: 'obs-08',
    divisionId: 'div-04',
    status: 'submitted',
    observedOn: '2026-10-05',
  },
  {
    id: 'obs-09',
    divisionId: 'div-01',
    status: 'resubmitted',
    observedOn: '2026-10-06',
  },
  {
    id: 'obs-10',
    divisionId: 'div-02',
    status: 'in_review',
    observedOn: '2026-10-06',
  },
  {
    id: 'obs-11',
    divisionId: 'div-03',
    status: 'in_review',
    observedOn: '2026-10-07',
  },
  {
    id: 'obs-12',
    divisionId: 'div-04',
    status: 'in_review',
    observedOn: '2026-10-07',
  },
  {
    id: 'obs-13',
    divisionId: 'div-01',
    status: 'in_review',
    observedOn: '2026-10-08',
  },
  {
    id: 'obs-14',
    divisionId: 'div-02',
    status: 'in_review',
    observedOn: '2026-10-08',
  },
  {
    id: 'obs-15',
    divisionId: 'div-03',
    status: 'in_review',
    observedOn: '2026-10-09',
  },
  {
    id: 'obs-16',
    divisionId: 'div-04',
    status: 'verified',
    observedOn: '2026-10-09',
  },
  {
    id: 'obs-17',
    divisionId: 'div-01',
    status: 'verified',
    observedOn: '2026-10-10',
  },
  {
    id: 'obs-18',
    divisionId: 'div-02',
    status: 'verified',
    observedOn: '2026-10-10',
  },
  {
    id: 'obs-19',
    divisionId: 'div-03',
    status: 'verified',
    observedOn: '2026-10-11',
  },
  {
    id: 'obs-20',
    divisionId: 'div-04',
    status: 'verified',
    observedOn: '2026-10-11',
  },
  {
    id: 'obs-21',
    divisionId: 'div-01',
    status: 'flagged',
    observedOn: '2026-10-12',
  },
  {
    id: 'obs-22',
    divisionId: 'div-02',
    status: 'flagged',
    observedOn: '2026-10-12',
  },
  {
    id: 'obs-23',
    divisionId: 'div-03',
    status: 'flagged',
    observedOn: '2026-10-13',
  },
  {
    id: 'obs-24',
    divisionId: 'div-04',
    status: 'flagged',
    observedOn: '2026-10-13',
  },
  {
    id: 'obs-25',
    divisionId: 'div-01',
    status: 'flagged',
    observedOn: '2026-10-14',
  },
  {
    id: 'obs-26',
    divisionId: 'div-02',
    status: 'flagged',
    observedOn: '2026-10-14',
  },
  {
    id: 'obs-27',
    divisionId: 'div-03',
    status: 'correction_requested',
    observedOn: '2026-10-15',
  },
  {
    id: 'obs-28',
    divisionId: 'div-04',
    status: 'referred',
    observedOn: '2026-10-15',
  },
  {
    id: 'obs-29',
    divisionId: 'div-01',
    status: 'referred',
    observedOn: '2026-10-16',
  },
  {
    id: 'obs-30',
    divisionId: 'div-02',
    status: 'referred',
    observedOn: '2026-10-16',
  },
  {
    id: 'obs-31',
    divisionId: 'div-03',
    status: 'referred',
    observedOn: '2026-10-17',
  },
  {
    id: 'obs-32',
    divisionId: 'div-04',
    status: 'referred',
    observedOn: '2026-10-17',
  },
  {
    id: 'obs-33',
    divisionId: 'div-01',
    status: 'referred',
    observedOn: '2026-10-18',
  },
];

export const practiceObservations: readonly Observation[] = Object.freeze(
  observations.map((observation) => Object.freeze(observation)),
);

const referrals: ExpertReferral[] = [
  { id: 'ref-01', observationId: 'obs-28', referredOn: '2026-10-18' },
  { id: 'ref-02', observationId: 'obs-29', referredOn: '2026-10-19' },
  { id: 'ref-03', observationId: 'obs-30', referredOn: '2026-10-20' },
  { id: 'ref-04', observationId: 'obs-31', referredOn: '2026-10-21' },
  { id: 'ref-05', observationId: 'obs-32', referredOn: '2026-10-22' },
  { id: 'ref-06', observationId: 'obs-33', referredOn: '2026-10-23' },
];

export const practiceReferrals: readonly ExpertReferral[] = Object.freeze(
  referrals.map((referral) => Object.freeze(referral)),
);

export const practiceDiseaseCatalog: readonly DiseaseCatalogEntry[] =
  Object.freeze([
    Object.freeze({ id: 'disease-01', name: 'Blister blight' }),
    Object.freeze({ id: 'disease-02', name: 'Grey blight' }),
    Object.freeze({ id: 'disease-107', name: 'Brown blight' }),
  ]);

const diagnoses: Diagnosis[] = [
  {
    id: 'diag-01',
    referralId: 'ref-01',
    diseaseId: 'disease-01',
    status: 'confirmed',
    recordedOn: '2026-10-21',
    confirmedOn: '2026-10-21',
  },
  {
    id: 'diag-02',
    referralId: 'ref-04',
    diseaseId: 'disease-02',
    status: 'confirmed',
    recordedOn: '2026-10-24',
    confirmedOn: '2026-10-24',
  },
];

export const practiceDiagnoses: readonly Diagnosis[] = Object.freeze(
  diagnoses.map((diagnosis) => Object.freeze(diagnosis)),
);
