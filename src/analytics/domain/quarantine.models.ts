/**
 * Isolated quarantine state models separating Capture evidence/content validation
 * quarantine from Review workflow quarantine.
 *
 * IMPORTANT: Authoritative business meanings, state vocabularies, and reporting
 * exclusion rules are strictly PENDING upstream owner contract confirmation.
 * These types are NOT exposed on public APIs and do NOT activate exclusion rules.
 */

export const QUARANTINE_CONTRACT_STATUS = 'pending upstream owner contract confirmation' as const;

export interface CaptureQuarantineRecord {
  readonly family: 'capture-quarantine';
  readonly owner: 'capture';
  readonly observationId: string;
  readonly revisionId: string;
  readonly quarantinedAt: string;
  readonly reasonCode: string | null;
  readonly state: 'quarantined' | 'pending_contract';
  readonly contractStatus: typeof QUARANTINE_CONTRACT_STATUS;
  readonly reportingExclusionRule: 'pending-confirmation';
}

export interface ReviewQuarantineRecord {
  readonly family: 'review-quarantine';
  readonly owner: 'review';
  readonly observationId: string;
  readonly referralId: string | null;
  readonly quarantinedAt: string;
  readonly reasonCode: string | null;
  readonly state: 'quarantined' | 'pending_contract';
  readonly contractStatus: typeof QUARANTINE_CONTRACT_STATUS;
  readonly reportingExclusionRule: 'pending-confirmation';
}

export type QuarantineRecord = CaptureQuarantineRecord | ReviewQuarantineRecord;

export function isCaptureQuarantineRecord(
  value: unknown,
): value is CaptureQuarantineRecord {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.family === 'capture-quarantine' &&
    candidate.owner === 'capture' &&
    typeof candidate.observationId === 'string' &&
    candidate.observationId.length > 0 &&
    typeof candidate.revisionId === 'string' &&
    candidate.revisionId.length > 0 &&
    candidate.contractStatus === QUARANTINE_CONTRACT_STATUS &&
    candidate.reportingExclusionRule === 'pending-confirmation'
  );
}

export function isReviewQuarantineRecord(
  value: unknown,
): value is ReviewQuarantineRecord {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.family === 'review-quarantine' &&
    candidate.owner === 'review' &&
    typeof candidate.observationId === 'string' &&
    candidate.observationId.length > 0 &&
    (candidate.referralId === null ||
      (typeof candidate.referralId === 'string' && candidate.referralId.length > 0)) &&
    candidate.contractStatus === QUARANTINE_CONTRACT_STATUS &&
    candidate.reportingExclusionRule === 'pending-confirmation'
  );
}
