// Provisional practice models for synthetic data and local calculations.
export type ObservationReviewStatus =
  | 'submitted'
  | 'resubmitted'
  | 'in_review'
  | 'verified'
  | 'flagged'
  | 'correction_requested'
  | 'referred';

export interface Estate {
  readonly id: string;
  readonly name: string;
}

export interface Division {
  readonly id: string;
  readonly estateId: Estate['id'];
  readonly name: string;
}

export interface Observation {
  readonly id: string;
  readonly divisionId: Division['id'];
  readonly status: ObservationReviewStatus;
  readonly observedOn: string;
}

export interface ExpertReferral {
  readonly id: string;
  readonly observationId: Observation['id'];
  readonly referredOn: string;
}

export const CASE_STATUSES = [
  'awaiting_diagnosis',
  'diagnosed',
  'closed',
] as const;

export type CaseStatus = (typeof CASE_STATUSES)[number];

export interface Case {
  readonly id: string;
  readonly referralId: ExpertReferral['id'];
  readonly linkedAt: string;
  readonly status: CaseStatus;
}

export interface DiseaseCatalogEntry {
  readonly id: string;
  readonly name: string;
}

interface DiagnosisRecord {
  readonly id: string;
  readonly referralId: ExpertReferral['id'];
  readonly caseId?: Case['id'];
  readonly diseaseId: DiseaseCatalogEntry['id'];
  readonly recordedOn: string;
  readonly invalidatedAt?: string | null;
}

export type Diagnosis = DiagnosisRecord &
  (
    | { readonly status: 'pending' }
    | { readonly status: 'confirmed'; readonly confirmedOn: string }
  );
