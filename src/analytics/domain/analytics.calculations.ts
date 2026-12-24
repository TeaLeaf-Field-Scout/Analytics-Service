import type {
  Diagnosis,
  ExpertReferral,
  Observation,
  ObservationReviewStatus,
} from './analytics.models.js';

import { percentage } from './reporting.js';

type ObservationStatusCounts = Record<ObservationReviewStatus, number>;

export function countObservationsByStatus(
  observations: readonly Observation[],
): ObservationStatusCounts {
  return observations.reduce<ObservationStatusCounts>(
    (counts, observation) => {
      counts[observation.status] += 1;
      return counts;
    },
    {
      submitted: 0,
      resubmitted: 0,
      in_review: 0,
      verified: 0,
      flagged: 0,
      correction_requested: 0,
      referred: 0,
    },
  );
}

export function countObservations(
  observations: readonly Observation[],
): number {
  return observations.length;
}

export function countVerifiedObservations(
  counts: ObservationStatusCounts,
): number {
  return counts.verified;
}

export function countAwaitingReview(counts: ObservationStatusCounts): number {
  return counts.submitted + counts.resubmitted + counts.in_review;
}

// Practice rule: these current statuses represent a recorded review outcome.
export function countReviewedObservations(
  counts: ObservationStatusCounts,
): number {
  return (
    counts.verified +
    counts.flagged +
    counts.correction_requested +
    counts.referred
  );
}

export function countFlaggedObservations(
  counts: ObservationStatusCounts,
): number {
  return counts.flagged;
}

export function calculateReviewRate(
  observations: readonly Observation[],
): number {
  const reviewed = countReviewedObservations(
    countObservationsByStatus(observations),
  );
  return percentage(reviewed, countObservations(observations));
}

// Practice rule: flag rate is the share of all observations currently flagged.
export function calculateFlagRate(
  observations: readonly Observation[],
): number {
  const flagged = countFlaggedObservations(
    countObservationsByStatus(observations),
  );
  return percentage(flagged, countObservations(observations));
}

export function countExpertReferrals(
  referrals: readonly ExpertReferral[],
): number {
  return referrals.length;
}

export function countConfirmedDiagnoses(
  diagnoses: readonly Diagnosis[],
): number {
  return diagnoses.filter((diagnosis) => diagnosis.status === 'confirmed')
    .length;
}
