import {
  practiceDiagnoses,
  practiceDiseaseCatalog,
  practiceDivisions,
  practiceEstates,
  practiceObservations,
  practiceReferrals,
} from '../infrastructure/analytics-records.fixture.js';
import {
  calculateFlagRate,
  calculateReviewRate,
  countAwaitingReview,
  countConfirmedDiagnoses,
  countExpertReferrals,
  countFlaggedObservations,
  countObservations,
  countObservationsByStatus,
  countReviewedObservations,
  countVerifiedObservations,
} from './analytics.calculations.js';
import type { Diagnosis, DiseaseCatalogEntry } from './analytics.models.js';

describe('Analytics calculations', () => {
  it('groups every supported status and calculates the practice totals', () => {
    const counts = countObservationsByStatus(practiceObservations);

    expect(counts).toEqual({
      submitted: 8,
      resubmitted: 1,
      in_review: 6,
      verified: 5,
      flagged: 6,
      correction_requested: 1,
      referred: 6,
    });
    expect(countObservations(practiceObservations)).toBe(33);
    expect(countVerifiedObservations(counts)).toBe(5);
    expect(countAwaitingReview(counts)).toBe(15);
    expect(countReviewedObservations(counts)).toBe(18);
    expect(countFlaggedObservations(counts)).toBe(6);
    expect(countExpertReferrals(practiceReferrals)).toBe(6);
    expect(countConfirmedDiagnoses(practiceDiagnoses)).toBe(2);
  });

  it('returns zero counts and rates for empty datasets', () => {
    const counts = countObservationsByStatus([]);

    expect(counts).toEqual({
      submitted: 0,
      resubmitted: 0,
      in_review: 0,
      verified: 0,
      flagged: 0,
      correction_requested: 0,
      referred: 0,
    });
    expect(countObservations([])).toBe(0);
    expect(countVerifiedObservations(counts)).toBe(0);
    expect(countAwaitingReview(counts)).toBe(0);
    expect(countReviewedObservations(counts)).toBe(0);
    expect(countFlaggedObservations(counts)).toBe(0);
    expect(countExpertReferrals([])).toBe(0);
    expect(countConfirmedDiagnoses([])).toBe(0);
    expect(calculateReviewRate([])).toBe(0);
    expect(calculateFlagRate([])).toBe(0);
  });

  it('counts a newly resubmitted observation as awaiting review', () => {
    const observations = [
      ...practiceObservations,
      {
        ...practiceObservations[0],
        id: 'test-resubmission',
        status: 'resubmitted' as const,
      },
    ];
    const counts = countObservationsByStatus(observations);

    expect(countObservations(observations)).toBe(34);
    expect(counts.resubmitted).toBe(2);
    expect(countAwaitingReview(counts)).toBe(16);
    expect(countReviewedObservations(counts)).toBe(18);
    expect(countObservations(practiceObservations)).toBe(33);
  });

  it('calculates percentages using all observations as the denominator', () => {
    expect(calculateReviewRate(practiceObservations)).toBeCloseTo(54.54545);
    expect(calculateFlagRate(practiceObservations)).toBeCloseTo(18.18182);
  });

  it('counts confirmed diagnoses for an added catalog entry and excludes pending ones', () => {
    const newDisease: DiseaseCatalogEntry = {
      id: 'disease-03',
      name: 'Brown blight',
    };
    const diagnosis: Diagnosis = {
      id: 'diag-03',
      referralId: 'ref-02',
      diseaseId: newDisease.id,
      status: 'pending',
      recordedOn: '2026-10-24',
    };

    expect(countConfirmedDiagnoses([...practiceDiagnoses, diagnosis])).toBe(2);
    expect(
      countConfirmedDiagnoses([
        ...practiceDiagnoses,
        { ...diagnosis, status: 'confirmed', confirmedOn: '2026-10-25' },
      ]),
    ).toBe(3);
  });

  it('keeps fixture collections and individual records frozen', () => {
    for (const records of [
      practiceEstates,
      practiceDivisions,
      practiceObservations,
      practiceReferrals,
      practiceDiseaseCatalog,
      practiceDiagnoses,
    ]) {
      expect(Object.isFrozen(records)).toBe(true);
      expect(records.every((record) => Object.isFrozen(record))).toBe(true);
    }
    expect(Reflect.set(practiceObservations[0], 'status', 'verified')).toBe(
      false,
    );
    expect(practiceObservations[0].status).toBe('submitted');
  });

  it('links observations to two estates and diagnoses to referred observations', () => {
    const divisions = new Map(
      practiceDivisions.map((division) => [division.id, division]),
    );
    const observations = new Map(
      practiceObservations.map((observation) => [observation.id, observation]),
    );
    const referrals = new Map(
      practiceReferrals.map((referral) => [referral.id, referral]),
    );
    const diseaseIds = new Set(
      practiceDiseaseCatalog.map((disease) => disease.id),
    );
    const estateIds = new Set(practiceEstates.map((estate) => estate.id));

    expect(observations.size).toBe(practiceObservations.length);
    expect(referrals.size).toBe(practiceReferrals.length);
    expect(
      new Set(
        practiceObservations.map(
          ({ divisionId }) => divisions.get(divisionId)?.estateId,
        ),
      ),
    ).toEqual(estateIds);
    expect(estateIds.size).toBe(2);
    expect(
      practiceReferrals.map(({ observationId }) => observationId).sort(),
    ).toEqual(
      practiceObservations
        .filter(({ status }) => status === 'referred')
        .map(({ id }) => id)
        .sort(),
    );

    for (const referral of practiceReferrals) {
      expect(
        referral.referredOn >=
          (observations.get(referral.observationId)?.observedOn ?? 'invalid'),
      ).toBe(true);
    }
    for (const diagnosis of practiceDiagnoses) {
      expect(diseaseIds.has(diagnosis.diseaseId)).toBe(true);
      expect(
        diagnosis.recordedOn >=
          (referrals.get(diagnosis.referralId)?.referredOn ?? 'invalid'),
      ).toBe(true);
    }
  });
});
