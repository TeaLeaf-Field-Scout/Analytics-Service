import {
  adaptSharedWireEnvelope,
  type InboxProcessingResult,
  type IngestionMetadata,
  type SharedWireEnvelope,
  type ValidatedEnvelope,
} from './durable-event-inbox.js';

/**
 * Isolated Stage F reconciliation contracts & deterministic in-memory projection
 * for Review referral initiation and Cases Gate G4 events.
 *
 * IMPORTANT:
 * - NOT wired into AppModule or any live event consumer / outbox polling loop.
 * - Cases <-> Analytics Gate G4 details are locked (confirmed by Pabodha Samudini,
 *   Cases Service Owner); live polling remains DISABLED pending Pabodha's Cases PR
 *   and Senuthi's finalized central service-to-service auth contract.
 * - Dot-namespaced event literals will be aligned only if centrally standardized later.
 * - Capture & Review unratified items remain strictly pending owner sign-off.
 */
export const UPSTREAM_CONTRACT_STATUS = 'pending final shared envelope freeze' as const;
export const CASES_G4_CONTRACT_STATUS =
  'locked (Cases <-> Analytics; live polling disabled pending Cases PR and central S2S auth)' as const;

export const CASES_OUTBOX_PULL_PATH = '/api/v1/integrations/outbox' as const;
export const CASES_OUTBOX_DEFAULT_LIMIT = 50;
export const CASES_OUTBOX_MAX_LIMIT = 100;

export const CASES_CATALOG_ACTIVE_PATH = '/api/v1/catalog/active' as const;
export const CASES_CATALOG_DISEASES_PATH = '/api/v1/catalog/diseases' as const;
export const CASES_CATALOG_DISEASE_BY_ID_PATH = '/api/v1/catalog/diseases/:diseaseId' as const;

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
  readonly estateId: string | null;
  readonly divisionId: string | null;
  readonly caseId: string | null;
  readonly status: 'awaiting_case_link' | 'linked' | 'closed';
  readonly referredAt: string;
  readonly linkedAt: string | null;
  readonly closedAt: string | null;
}

export interface ReconciledDiagnosisRecord {
  readonly diagnosisId: string;
  readonly caseId: string;
  readonly referralId: string;
  readonly observationId: string;
  readonly estateId: string;
  readonly divisionId: string;
  readonly diseaseId: string;
  readonly diseaseName: string | null;
  readonly catalogVersionPinned: number;
  readonly severity: string;
  readonly recordedBy: string;
  readonly confirmedAt: string;
  readonly immutableV1: true;
}

export interface ReconciledCatalogVersionRecord {
  readonly catalogId: string;
  readonly version: number;
  readonly publishedAt: string;
}

export interface CasesOutboxPullQuery {
  readonly after?: string;
  readonly limit?: number;
}

export interface CasesOutboxPullPage<TItem = SharedWireEnvelope> {
  readonly items: readonly TItem[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

export interface CatalogDiseaseRecord {
  readonly diseaseId: string;
  readonly displayName: string;
  readonly status: 'active' | 'inactive';
  readonly catalogVersion?: number;
}

export interface MappedCasesActiveCatalog {
  readonly activeVersionNumber: number;
  readonly activeVersionStatus: 'active';
  readonly diseases: readonly CatalogDiseaseRecord[];
}

const UTC_ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;
const DISEASE_ID_PATTERN = /^DIS-[A-Za-z0-9_-]+$/;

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

function strictUtcIso(value: unknown): value is string {
  if (typeof value !== 'string' || !UTC_ISO_PATTERN.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed);
}

/**
 * Validates and builds a read-only non-destructive query string for Cases outbox pull:
 * `GET /api/v1/integrations/outbox?after=<cursor>&limit=50`
 * Omitting `after` triggers a full monotonic replay from the beginning.
 */
export function buildCasesOutboxPullQuery(query: CasesOutboxPullQuery = {}): {
  readonly path: string;
  readonly limit: number;
  readonly after: string | undefined;
} {
  const limit = query.limit ?? CASES_OUTBOX_DEFAULT_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > CASES_OUTBOX_MAX_LIMIT) {
    throw new RangeError(
      `Cases outbox pull limit must be an integer between 1 and ${CASES_OUTBOX_MAX_LIMIT}.`,
    );
  }
  if (query.after !== undefined && !nonEmpty(query.after)) {
    throw new RangeError('Cases outbox pull cursor "after" must be a non-empty string when supplied.');
  }
  const params = new URLSearchParams();
  if (query.after !== undefined) params.set('after', query.after);
  params.set('limit', String(limit));
  return Object.freeze({
    path: `${CASES_OUTBOX_PULL_PATH}?${params.toString()}`,
    limit,
    after: query.after,
  });
}

/**
 * Validates the Cases outbox pull response envelope `{ items, nextCursor, hasMore }`.
 * Fails closed on malformed pages, oversized batches, or inconsistent cursor state.
 */
export function validateCasesOutboxPullPage<TItem = SharedWireEnvelope>(
  raw: unknown,
  maxLimit: number = CASES_OUTBOX_MAX_LIMIT,
): CasesOutboxPullPage<TItem> {
  if (!Number.isSafeInteger(maxLimit) || maxLimit < 1 || maxLimit > CASES_OUTBOX_MAX_LIMIT) {
    throw new RangeError(`maxLimit must be between 1 and ${CASES_OUTBOX_MAX_LIMIT}.`);
  }
  if (!isPlainRecord(raw)) {
    throw new Error('Cases outbox pull response must be a JSON object.');
  }
  const { items, nextCursor, hasMore } = raw;
  if (!Array.isArray(items) || items.length > maxLimit) {
    throw new Error(`Cases outbox pull items must be an array of at most ${maxLimit} entries.`);
  }
  if (typeof hasMore !== 'boolean') {
    throw new Error('Cases outbox pull response requires boolean hasMore.');
  }
  if (nextCursor !== null && !nonEmpty(nextCursor)) {
    throw new Error('Cases outbox pull nextCursor must be null or a non-empty string.');
  }
  if (hasMore && nextCursor === null) {
    throw new Error('Cases outbox pull response with hasMore=true must include a non-null nextCursor.');
  }
  return Object.freeze({
    items: Object.freeze([...items]) as readonly TItem[],
    nextCursor,
    hasMore,
  });
}

/**
 * Validates the unpaginated Cases disease catalog payload from
 * `GET /api/v1/catalog/active` or `GET /api/v1/catalog/diseases` (incl. `?status=inactive`).
 * Rejects paginated/truncated wrapper objects so inactive historical labels are never dropped.
 */
export function validateUnpaginatedCatalogDiseases(raw: unknown): readonly CatalogDiseaseRecord[] {
  if (!Array.isArray(raw)) {
    throw new Error('Cases catalog diseases response must be a full unpaginated array.');
  }
  const seen = new Set<string>();
  const records: CatalogDiseaseRecord[] = [];
  for (const entry of raw) {
    if (!isPlainRecord(entry)) {
      throw new Error('Catalog disease entry must be a JSON object.');
    }
    const { diseaseId, displayName, status, catalogVersion } = entry;
    if (!nonEmpty(diseaseId) || !DISEASE_ID_PATTERN.test(diseaseId)) {
      throw new Error('Catalog diseaseId must use canonical DIS-* format.');
    }
    if (!nonEmpty(displayName)) {
      throw new Error('Catalog displayName must be a non-empty string.');
    }
    if (status !== 'active' && status !== 'inactive') {
      throw new Error('Catalog disease status must be "active" or "inactive".');
    }
    if (catalogVersion !== undefined && !positiveInt(catalogVersion)) {
      throw new Error('Catalog disease catalogVersion must be a positive integer when provided.');
    }
    if (seen.has(diseaseId)) {
      throw new Error(`Duplicate catalog diseaseId "${diseaseId}".`);
    }
    seen.add(diseaseId);
    records.push(
      Object.freeze({
        diseaseId,
        displayName,
        status,
        ...(catalogVersion !== undefined ? { catalogVersion } : {}),
      }),
    );
  }
  return Object.freeze(records);
}

/**
 * Pure compatibility mapper for `tealeaf-cases-service` (`8ea094a`)
 * `GET /api/v1/catalog/diseases`, which returns unpaginated `DiseaseSummaryDto[]`
 * using `name` instead of `displayName`. Fails closed on wrappers, duplicates, or invalid fields.
 */
export function mapCasesCatalogDiseasesDto(raw: unknown): readonly CatalogDiseaseRecord[] {
  if (!Array.isArray(raw)) {
    throw new Error('Cases catalog diseases DTO must be a full unpaginated array.');
  }
  const seen = new Set<string>();
  const records: CatalogDiseaseRecord[] = [];
  for (const entry of raw) {
    if (!isPlainRecord(entry)) {
      throw new Error('Cases catalog disease DTO entry must be a JSON object.');
    }
    const { diseaseId, name, status, catalogVersion } = entry;
    if (!nonEmpty(diseaseId) || !DISEASE_ID_PATTERN.test(diseaseId)) {
      throw new Error('Cases catalog diseaseId must use canonical DIS-* format.');
    }
    if (!nonEmpty(name)) {
      throw new Error('Cases catalog disease name must be a non-empty trimmed string.');
    }
    if (status !== 'active' && status !== 'inactive') {
      throw new Error('Cases catalog disease status must be "active" or "inactive".');
    }
    if (catalogVersion !== undefined && !positiveInt(catalogVersion)) {
      throw new Error('Cases catalog disease catalogVersion must be a positive integer when provided.');
    }
    if (seen.has(diseaseId)) {
      throw new Error(`Duplicate catalog diseaseId "${diseaseId}".`);
    }
    seen.add(diseaseId);
    records.push(
      Object.freeze({
        diseaseId,
        displayName: name,
        status,
        ...(catalogVersion !== undefined ? { catalogVersion } : {}),
      }),
    );
  }
  return Object.freeze(records);
}

/**
 * Pure compatibility mapper for `tealeaf-cases-service` (`8ea094a`)
 * `GET /api/v1/catalog/active`, which returns `{ activeVersion, diseases }` with
 * `activeVersion.status` capitalized as `'Active'`. Normalizes `'Active'`/`'active'` to `'active'`.
 */
export function mapCasesActiveCatalogDto(raw: unknown): MappedCasesActiveCatalog {
  if (!isPlainRecord(raw)) {
    throw new Error('Cases active catalog DTO must be a JSON object.');
  }
  const { activeVersion, diseases } = raw;
  if (!isPlainRecord(activeVersion)) {
    throw new Error('Cases active catalog DTO requires an activeVersion object.');
  }
  const { versionNumber, status } = activeVersion;
  if (!positiveInt(versionNumber)) {
    throw new Error('Cases activeVersion.versionNumber must be a positive integer.');
  }
  if (status !== 'Active' && status !== 'active') {
    throw new Error('Cases activeVersion.status must be "Active" or "active".');
  }
  const mappedDiseases = mapCasesCatalogDiseasesDto(diseases);
  if (mappedDiseases.some((disease) => disease.status !== 'active')) {
    throw new Error('Cases active catalog diseases must all have status "active".');
  }
  return Object.freeze({
    activeVersionNumber: versionNumber,
    activeVersionStatus: 'active' as const,
    diseases: mappedDiseases,
  });
}

/**
 * Resolves a historical disease label using canonical `DIS-*` catalog records first
 * (active or inactive), falling back to the optional `DiagnosisConfirmed.diseaseName`
 * safeguard snapshot, and finally the opaque `diseaseId`.
 */
export function resolveHistoricalDiseaseLabel(
  diagnosis: Pick<ReconciledDiagnosisRecord, 'diseaseId' | 'diseaseName'>,
  catalog: readonly CatalogDiseaseRecord[],
): string {
  const match = catalog.find((entry) => entry.diseaseId === diagnosis.diseaseId);
  if (match) return match.displayName;
  if (diagnosis.diseaseName && nonEmpty(diagnosis.diseaseName)) return diagnosis.diseaseName;
  return diagnosis.diseaseId;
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
 * Pure, isolated Stage F reconciliation projector for Review & locked Cases Gate G4 events.
 * Uses the strict 8-field Master Standard v0.9 wire envelope + separate IngestionMetadata.
 */
export class IsolatedUpstreamReconciliationProjector {
  readonly contractStatus = UPSTREAM_CONTRACT_STATUS;
  readonly casesG4ContractStatus = CASES_G4_CONTRACT_STATUS;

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
    // Enforce frozen Cases outbox envelope constraints alongside Master Standard v0.9.
    if (envelope.eventVersion !== 1 || !strictUtcIso(envelope.occurredAt)) {
      return this.invalid(
        envelope,
        'Event envelope requires eventVersion=1 and UTC ISO 8601 occurredAt.',
      );
    }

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
          estateId: nonEmpty(payload.estateId) ? payload.estateId : null,
          divisionId: nonEmpty(payload.divisionId) ? payload.divisionId : null,
          caseId: null,
          status: 'awaiting_case_link',
          referredAt: envelope.occurredAt,
          linkedAt: null,
          closedAt: null,
        });
        return undefined;
      }
      case 'CaseLinked': {
        if (
          !nonEmpty(payload.caseId) ||
          !nonEmpty(payload.referralId) ||
          !nonEmpty(payload.observationId) ||
          !nonEmpty(payload.estateId) ||
          !nonEmpty(payload.divisionId) ||
          !strictUtcIso(payload.linkedAt)
        ) {
          return this.invalid(
            envelope,
            'CaseLinked requires caseId, referralId, observationId, estateId, divisionId, and UTC ISO 8601 linkedAt.',
          );
        }
        const referral = this.referrals.get(payload.referralId);
        if (!referral) {
          return this.invalid(envelope, 'CaseLinked requires an existing referral record.');
        }
        if (referral.observationId !== payload.observationId) {
          return {
            outcome: 'conflict',
            eventId: envelope.eventId,
            producerId: envelope.producerId,
            aggregateVersion: envelope.aggregateVersion,
            reason: 'CaseLinked observationId does not match referral.',
          };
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
        if (
          (referral.estateId !== null && referral.estateId !== payload.estateId) ||
          (referral.divisionId !== null && referral.divisionId !== payload.divisionId)
        ) {
          return {
            outcome: 'conflict',
            eventId: envelope.eventId,
            producerId: envelope.producerId,
            aggregateVersion: envelope.aggregateVersion,
            reason: 'CaseLinked estateId/divisionId does not match referral scope.',
          };
        }
        this.referrals.set(payload.referralId, {
          ...referral,
          estateId: payload.estateId,
          divisionId: payload.divisionId,
          caseId: payload.caseId,
          status: referral.status === 'closed' ? 'closed' : 'linked',
          linkedAt: referral.linkedAt ?? payload.linkedAt,
        });
        this.caseToReferral.set(payload.caseId, payload.referralId);
        return undefined;
      }
      case 'DiagnosisConfirmed': {
        if (
          !nonEmpty(payload.diagnosisId) ||
          !nonEmpty(payload.caseId) ||
          !nonEmpty(payload.referralId) ||
          !nonEmpty(payload.observationId) ||
          !nonEmpty(payload.estateId) ||
          !nonEmpty(payload.divisionId) ||
          !nonEmpty(payload.diseaseId) ||
          !positiveInt(payload.catalogVersionPinned) ||
          !nonEmpty(payload.severity) ||
          !nonEmpty(payload.recordedBy) ||
          !strictUtcIso(payload.confirmedAt)
        ) {
          return this.invalid(
            envelope,
            'DiagnosisConfirmed requires diagnosisId, caseId, referralId, observationId, estateId, divisionId, diseaseId, catalogVersionPinned, severity, recordedBy, and UTC ISO 8601 confirmedAt.',
          );
        }
        if (payload.diseaseName !== undefined && payload.diseaseName !== null && !nonEmpty(payload.diseaseName)) {
          return this.invalid(envelope, 'DiagnosisConfirmed optional diseaseName must be a non-empty string when supplied.');
        }
        const referralId = this.caseToReferral.get(payload.caseId);
        const referral = referralId ? this.referrals.get(referralId) : undefined;
        if (!referral) {
          return this.invalid(envelope, 'DiagnosisConfirmed requires a linked case.');
        }
        if (
          referral.referralId !== payload.referralId ||
          referral.observationId !== payload.observationId ||
          referral.estateId !== payload.estateId ||
          referral.divisionId !== payload.divisionId
        ) {
          return {
            outcome: 'conflict',
            eventId: envelope.eventId,
            producerId: envelope.producerId,
            aggregateVersion: envelope.aggregateVersion,
            reason: 'DiagnosisConfirmed scope/linkage fields do not match the linked case.',
          };
        }
        // Immutable v1 posture: existing diagnosisId cannot be overwritten or mutated.
        if (this.diagnoses.has(payload.diagnosisId)) {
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
          referralId: payload.referralId,
          observationId: payload.observationId,
          estateId: payload.estateId,
          divisionId: payload.divisionId,
          diseaseId: payload.diseaseId,
          diseaseName: typeof payload.diseaseName === 'string' ? payload.diseaseName : null,
          catalogVersionPinned: payload.catalogVersionPinned,
          severity: payload.severity,
          recordedBy: payload.recordedBy,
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
