import {
  adaptSharedWireEnvelope,
  type InboxProcessingResult,
  type IngestionMetadata,
  type ValidatedEnvelope,
} from './durable-event-inbox.js';

/**
 * Isolated Stage F reconciliation contracts & deterministic in-memory projection
 * for Review referral initiation and Cases Gate G4 events.
 *
 * IMPORTANT:
 * - NOT wired into AppModule or any live event consumer/subscription.
 * - Unratified upstream field names remain explicitly marked pending final shared envelope freeze.
 * - Does NOT activate Capture/Review quarantine exclusion rules or official SLA definitions.
 */
export const UPSTREAM_CONTRACT_STATUS = 'pending final shared envelope freeze' as const;

export const PROHIBITED_CAPTURE_FIELDS = [
  'photoBytes',
  'signedUrl',
  'latitude',
  'longitude',
  'gps',
] as const;

export type UpstreamEventFamily =
  | 'ExpertReviewRequested'
  | 'CaseLinked'
  | 'DiagnosisConfirmed'
  | 'CaseClosed'
  | 'CatalogVersionPublished';

export interface ReconciledReferralRecord {
  readonly referralId: string;
  readonly observationId: string;
  readonly caseId: string | null;
  readonly status: 'awaiting_case_link' | 'linked' | 'closed';
  readonly referredAt: string;
  readonly linkedAt: string | null;
  readonly closedAt: string | null;
}

export interface ReconciledDiagnosisRecord {
  readonly diagnosisId: string;
  readonly caseId: string;
  readonly observationId: string;
  readonly diseaseId: string;
  readonly catalogVersion: number | null;
  readonly confirmedAt: string;
  readonly immutableV1: true;
}

export interface ReconciledCatalogVersionRecord {
  readonly catalogId: string;
  readonly version: number;
  readonly publishedAt: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function positiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isoUtc(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed);
}

/**
 * Deterministic Gate G4 diagnosis precedence:
 * most recent `confirmedAt DESC`, tie-broken by `diagnosisId ASC`.
 */
export function selectPrimaryDiagnosis(
  diagnoses: readonly ReconciledDiagnosisRecord[],
): ReconciledDiagnosisRecord | undefined {
  if (diagnoses.length === 0) return undefined;
  return [...diagnoses].sort((a, b) => {
    const timeDiff = Date.parse(b.confirmedAt) - Date.parse(a.confirmedAt);
    if (timeDiff !== 0) return timeDiff;
    return a.diagnosisId.localeCompare(b.diagnosisId);
  })[0];
}

export function isAfterCutoff(occurredAt: string, snapshotCutoffIso: string): boolean {
  return Date.parse(occurredAt) > Date.parse(snapshotCutoffIso);
}

/**
 * Pure, isolated Stage F reconciliation projector for Review & Cases Gate G4 events.
 * Uses the strict 8-field Master Standard v0.9 wire envelope + separate IngestionMetadata.
 */
export class IsolatedUpstreamReconciliationProjector {
  readonly contractStatus = UPSTREAM_CONTRACT_STATUS;

  private readonly seenEvents = new Map<string, string>();
  private readonly referrals = new Map<string, ReconciledReferralRecord>();
  private readonly caseToReferral = new Map<string, string>();
  private readonly diagnoses = new Map<string, ReconciledDiagnosisRecord>();
  private readonly catalogVersions = new Map<string, ReconciledCatalogVersionRecord>();
  private readonly aggregateVersions = new Map<string, number>();

  constructor(private readonly snapshotCutoffIso?: string) {}

  applyWireEvent(
    rawWireEnvelope: unknown,
    metadata: IngestionMetadata,
  ): InboxProcessingResult {
    const adapted = adaptSharedWireEnvelope(rawWireEnvelope, metadata);
    if (!adapted.ok) {
      return {
        outcome: 'invalid-envelope',
        eventId: null,
        producerId: null,
        aggregateVersion: null,
        reason: adapted.reason,
      };
    }
    return this.applyValidated(adapted.envelope);
  }

  private applyValidated(envelope: ValidatedEnvelope): InboxProcessingResult {
    if (this.snapshotCutoffIso && isAfterCutoff(envelope.occurredAt, this.snapshotCutoffIso)) {
      return {
        outcome: 'rejected' as never,
        eventId: envelope.eventId,
        producerId: envelope.producerId,
        aggregateVersion: envelope.aggregateVersion,
        reason: 'Event occurred after snapshot cutoff.',
      };
    }

    const eventKey = `${envelope.producerId}:${envelope.eventId}`;
    const priorFingerprint = this.seenEvents.get(eventKey);
    if (priorFingerprint !== undefined) {
      return priorFingerprint === envelope.fingerprint
        ? {
            outcome: 'duplicate',
            eventId: envelope.eventId,
            producerId: envelope.producerId,
            aggregateVersion: envelope.aggregateVersion,
          }
        : {
            outcome: 'conflict',
            eventId: envelope.eventId,
            producerId: envelope.producerId,
            aggregateVersion: envelope.aggregateVersion,
            reason: 'Event ID already exists with a different payload fingerprint.',
          };
    }

    const aggKey = `${envelope.producerId}:${envelope.aggregateType}:${envelope.aggregateId}`;
    const currentVersion = this.aggregateVersions.get(aggKey) ?? 0;
    if (envelope.aggregateVersion <= currentVersion) {
      return {
        outcome: 'stale',
        eventId: envelope.eventId,
        producerId: envelope.producerId,
        aggregateVersion: envelope.aggregateVersion,
      };
    }
    if (
      (currentVersion === 0 && envelope.previousAggregateVersion !== null) ||
      (currentVersion > 0 &&
        envelope.previousAggregateVersion !== currentVersion &&
        envelope.aggregateVersion !== currentVersion + 1)
    ) {
      return {
        outcome: 'version-gap',
        eventId: envelope.eventId,
        producerId: envelope.producerId,
        aggregateVersion: envelope.aggregateVersion,
        reason: 'Missing predecessor aggregate version.',
      };
    }

    if (!isPlainRecord(envelope.payload)) {
      return this.invalid(envelope, 'Payload must be a JSON object.');
    }
    const payload = envelope.payload;

    // Reject any prohibited sensitive Capture media/location fields if ever attached.
    for (const forbidden of PROHIBITED_CAPTURE_FIELDS) {
      if (forbidden in payload) {
        return this.invalid(envelope, `Prohibited field "${forbidden}" is rejected.`);
      }
    }

    const error = this.projectByType(envelope, payload);
    if (error) {
      return error;
    }

    this.seenEvents.set(eventKey, envelope.fingerprint);
    this.aggregateVersions.set(aggKey, envelope.aggregateVersion);
    return {
      outcome: 'applied',
      eventId: envelope.eventId,
      producerId: envelope.producerId,
      aggregateVersion: envelope.aggregateVersion,
    };
  }

  private invalid(envelope: ValidatedEnvelope, reason: string): InboxProcessingResult {
    return {
      outcome: 'invalid-envelope',
      eventId: envelope.eventId,
      producerId: envelope.producerId,
      aggregateVersion: envelope.aggregateVersion,
      reason,
    };
  }

  private projectByType(
    envelope: ValidatedEnvelope,
    payload: Record<string, unknown>,
  ): InboxProcessingResult | undefined {
    switch (envelope.eventType) {
      case 'ExpertReviewRequested': {
        if (!nonEmpty(payload.referralId) || !nonEmpty(payload.observationId)) {
          return this.invalid(envelope, 'ExpertReviewRequested requires referralId and observationId.');
        }
        // Explicitly allow nullable caseId during Review referral initiation prior to CaseLinked.
        if (payload.caseId !== null && payload.caseId !== undefined) {
          return this.invalid(envelope, 'ExpertReviewRequested must carry nullable caseId prior to CaseLinked.');
        }
        if (this.referrals.has(payload.referralId)) {
          return this.invalid(envelope, 'Referral already initiated.');
        }
        this.referrals.set(payload.referralId, {
          referralId: payload.referralId,
          observationId: payload.observationId,
          caseId: null,
          status: 'awaiting_case_link',
          referredAt: envelope.occurredAt,
          linkedAt: null,
          closedAt: null,
        });
        return undefined;
      }
      case 'CaseLinked':
      case 'ExpertCaseLinked': {
        if (!nonEmpty(payload.referralId) || !nonEmpty(payload.caseId)) {
          return this.invalid(envelope, 'CaseLinked requires referralId and caseId.');
        }
        const referral = this.referrals.get(payload.referralId);
        if (!referral) {
          return this.invalid(envelope, 'CaseLinked requires an existing referral record.');
        }
        if (referral.caseId !== null && referral.caseId !== payload.caseId) {
          return {
            outcome: 'conflict',
            eventId: envelope.eventId,
            producerId: envelope.producerId,
            aggregateVersion: envelope.aggregateVersion,
            reason: 'Referral is already linked to a different caseId.',
          };
        }
        this.referrals.set(payload.referralId, {
          ...referral,
          caseId: payload.caseId,
          status: referral.status === 'closed' ? 'closed' : 'linked',
          linkedAt: referral.linkedAt ?? envelope.occurredAt,
        });
        this.caseToReferral.set(payload.caseId, payload.referralId);
        return undefined;
      }
      case 'DiagnosisConfirmed': {
        if (
          !nonEmpty(payload.diagnosisId) ||
          !nonEmpty(payload.caseId) ||
          !nonEmpty(payload.diseaseId) ||
          !isoUtc(payload.confirmedAt)
        ) {
          return this.invalid(envelope, 'DiagnosisConfirmed requires diagnosisId, caseId, diseaseId, and confirmedAt.');
        }
        if (payload.catalogVersion !== undefined && payload.catalogVersion !== null && !positiveInt(payload.catalogVersion)) {
          return this.invalid(envelope, 'DiagnosisConfirmed catalogVersion must be a positive integer when supplied.');
        }
        const referralId = this.caseToReferral.get(payload.caseId);
        const referral = referralId ? this.referrals.get(referralId) : undefined;
        if (!referral) {
          return this.invalid(envelope, 'DiagnosisConfirmed requires a linked case.');
        }
        // Immutable v1 posture: existing diagnosisId cannot be overwritten or mutated.
        const existing = this.diagnoses.get(payload.diagnosisId);
        if (existing) {
          return {
            outcome: 'conflict',
            eventId: envelope.eventId,
            producerId: envelope.producerId,
            aggregateVersion: envelope.aggregateVersion,
            reason: 'Confirmed diagnosis v1 is immutable.',
          };
        }
        this.diagnoses.set(payload.diagnosisId, {
          diagnosisId: payload.diagnosisId,
          caseId: payload.caseId,
          observationId: referral.observationId,
          diseaseId: payload.diseaseId,
          catalogVersion: typeof payload.catalogVersion === 'number' ? payload.catalogVersion : null,
          confirmedAt: payload.confirmedAt,
          immutableV1: true,
        });
        return undefined;
      }
      case 'CaseClosed': {
        if (!nonEmpty(payload.caseId)) {
          return this.invalid(envelope, 'CaseClosed requires caseId.');
        }
        const referralId = this.caseToReferral.get(payload.caseId);
        const referral = referralId ? this.referrals.get(referralId) : undefined;
        if (!referral) {
          return this.invalid(envelope, 'CaseClosed requires a linked case.');
        }
        this.referrals.set(referralId!, {
          ...referral,
          status: 'closed',
          closedAt: referral.closedAt ?? envelope.occurredAt,
        });
        return undefined;
      }
      case 'CatalogVersionPublished': {
        if (!nonEmpty(payload.catalogId) || !positiveInt(payload.version)) {
          return this.invalid(envelope, 'CatalogVersionPublished requires catalogId and positive integer version.');
        }
        const key = `${payload.catalogId}:${payload.version}`;
        if (this.catalogVersions.has(key)) {
          return {
            outcome: 'conflict',
            eventId: envelope.eventId,
            producerId: envelope.producerId,
            aggregateVersion: envelope.aggregateVersion,
            reason: 'Catalog version already published.',
          };
        }
        this.catalogVersions.set(key, {
          catalogId: payload.catalogId,
          version: payload.version,
          publishedAt: envelope.occurredAt,
        });
        return undefined;
      }
      default:
        return this.invalid(envelope, `Unsupported upstream reconciliation event type "${envelope.eventType}".`);
    }
  }

  getReferral(referralId: string): ReconciledReferralRecord | undefined {
    return this.referrals.get(referralId);
  }

  getDiagnosesForCase(caseId: string): readonly ReconciledDiagnosisRecord[] {
    return [...this.diagnoses.values()].filter((d) => d.caseId === caseId);
  }

  getPrimaryDiagnosisForCase(caseId: string): ReconciledDiagnosisRecord | undefined {
    return selectPrimaryDiagnosis(this.getDiagnosesForCase(caseId));
  }

  getCatalogVersion(catalogId: string, version: number): ReconciledCatalogVersionRecord | undefined {
    return this.catalogVersions.get(`${catalogId}:${version}`);
  }
}
