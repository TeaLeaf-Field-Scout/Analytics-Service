/** Internal synthetic evidence. These fields do not describe the future Capture transport. */
export interface SyntheticCaptureApplication {
  readonly provenance: 'synthetic-capture';
  readonly kind: 'original-finalized' | 'correction-applied';
  readonly evidenceId: string;
  readonly observationId: string;
  readonly revisionId: string;
  readonly revisionNumber: number;
  readonly previousRevisionId: string | null;
  readonly estateId: string;
  readonly divisionId: string;
  readonly capturedAt: string;
  readonly appliedAt: string;
  readonly suspectedDiseaseId: string | null;
}

export type RevisionOutcome =
  | 'applied' | 'duplicate' | 'workflow-only' | 'after-cutoff'
  | 'malformed' | 'untrusted' | 'conflict' | 'unknown-observation' | 'revision-gap';

interface ObservationState {
  effective: SyntheticCaptureApplication;
  readonly revisions: Map<number, SyntheticCaptureApplication>;
  readonly revisionIds: Set<string>;
}

const workflowKinds = new Set<string>([
  'correction-pending', 'correction-submitted', 'review-approved',
  'review-rejected', 'correction-withdrawn',
]);

function id(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function instant(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() ===
    (value.includes('.') ? value : value.slice(0, -1) + '.000Z');
}

function application(value: Record<string, unknown>): SyntheticCaptureApplication | undefined {
  const {
    kind, evidenceId, observationId, revisionId, revisionNumber, previousRevisionId,
    estateId, divisionId, capturedAt, appliedAt, suspectedDiseaseId,
  } = value;
  if (
    (kind !== 'original-finalized' && kind !== 'correction-applied') ||
    !id(evidenceId) || !id(observationId) || !id(revisionId) ||
    typeof revisionNumber !== 'number' || !Number.isSafeInteger(revisionNumber) || revisionNumber < 1 ||
    !id(estateId) || !id(divisionId) || !instant(capturedAt) || !instant(appliedAt) ||
    Date.parse(appliedAt) < Date.parse(capturedAt) ||
    (suspectedDiseaseId !== null && !id(suspectedDiseaseId))
  ) return undefined;
  if (previousRevisionId !== null && !id(previousRevisionId)) return undefined;
  if (kind === 'original-finalized'
    ? revisionNumber !== 1 || previousRevisionId !== null
    : revisionNumber < 2 || !id(previousRevisionId)) return undefined;
  return Object.freeze({
    provenance: 'synthetic-capture', kind, evidenceId, observationId, revisionId, revisionNumber,
    previousRevisionId,
    estateId, divisionId, capturedAt, appliedAt, suspectedDiseaseId,
  });
}

// Stable ordering of the validated record makes replay independent of input key order.
function sameRevision(a: SyntheticCaptureApplication, b: SyntheticCaptureApplication) {
  const { evidenceId: _a, ...left } = a;
  const { evidenceId: _b, ...right } = b;
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Request-local synthetic state. Only the trusted in-process fixture supplies evidence. */
export class EffectiveRevisionProjection {
  private readonly observations = new Map<string, ObservationState>();
  private readonly evidence = new Map<string, SyntheticCaptureApplication>();

  constructor(private readonly cutoff: number) {}

  fork(): EffectiveRevisionProjection {
    const copy = new EffectiveRevisionProjection(this.cutoff);
    for (const [id, state] of this.observations) {
      copy.observations.set(id, {
        effective: state.effective,
        revisions: new Map(state.revisions),
        revisionIds: new Set(state.revisionIds),
      });
    }
    for (const [id, evidence] of this.evidence) copy.evidence.set(id, evidence);
    return copy;
  }

  effective(observationId: string): SyntheticCaptureApplication | undefined {
    return this.observations.get(observationId)?.effective;
  }

  apply(input: unknown): RevisionOutcome {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) return 'malformed';
    const value = input as Record<string, unknown>;
    if (typeof value.kind === 'string' && workflowKinds.has(value.kind)) {
      if (value.provenance !== 'synthetic-review') return 'untrusted';
      return id(value.observationId) && id(value.revisionId) ? 'workflow-only' : 'malformed';
    }
    if (value.provenance !== 'synthetic-capture') return 'untrusted';
    const next = application(value);
    if (!next || !Number.isFinite(this.cutoff)) return 'malformed';
    const received = this.evidence.get(next.evidenceId);
    if (received) return sameRevision(received, next) ? 'duplicate' : 'conflict';
    if (Date.parse(next.appliedAt) > this.cutoff) return 'after-cutoff';

    const state = this.observations.get(next.observationId);
    if (!state) {
      if (next.kind !== 'original-finalized') return 'unknown-observation';
      this.observations.set(next.observationId, {
        effective: next,
        revisions: new Map([[next.revisionNumber, next]]),
        revisionIds: new Set([next.revisionId]),
      });
      this.evidence.set(next.evidenceId, next);
      return 'applied';
    }

    const previous = state.effective;
    const known = state.revisions.get(next.revisionNumber);
    if (known) {
      if (!sameRevision(known, next)) return 'conflict';
      this.evidence.set(next.evidenceId, next);
      return 'duplicate';
    }
    if (
      next.estateId !== previous.estateId || next.divisionId !== previous.divisionId ||
      next.capturedAt !== previous.capturedAt || state.revisionIds.has(next.revisionId) ||
      Date.parse(next.appliedAt) < Date.parse(previous.appliedAt)
    ) return 'conflict';
    if (next.revisionNumber !== previous.revisionNumber + 1) return 'revision-gap';
    if (next.previousRevisionId !== previous.revisionId) return 'conflict';

    state.revisions.set(next.revisionNumber, next);
    state.revisionIds.add(next.revisionId);
    this.evidence.set(next.evidenceId, next);
    state.effective = next;
    return 'applied';
  }
}
