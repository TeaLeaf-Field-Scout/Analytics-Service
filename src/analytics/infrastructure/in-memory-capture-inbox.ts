import type {
  IngestionOutcome, ReplayResult, SyntheticCaptureInbox, ValidatedCaptureEvent,
} from '../application/synthetic-capture-ingestion.js';
import { EffectiveRevisionProjection } from '../domain/effective-revision.js';

type InboxRecord = Readonly<{ fingerprint: string; outcome: IngestionOutcome }>;
interface State {
  projection: EffectiveRevisionProjection;
  readonly records: Map<string, InboxRecord>;
  readonly versions: Map<string, { current: number; predecessor: number | null }>;
}

export const SYNTHETIC_INBOX_CAPACITY = 256;

/** One synchronous transaction per instance. No draft is visible to readers. */
export class InMemoryCaptureInbox implements SyntheticCaptureInbox {
  private active: State;
  private processing = false;

  constructor(
    private readonly cutoff: number,
    private readonly capacity = SYNTHETIC_INBOX_CAPACITY,
    private readonly beforePublish?: () => void,
  ) {
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > SYNTHETIC_INBOX_CAPACITY) {
      throw new RangeError('Invalid synthetic inbox capacity.');
    }
    this.active = this.empty();
  }

  private empty(): State {
    return { projection: new EffectiveRevisionProjection(this.cutoff), records: new Map(), versions: new Map() };
  }

  private stage(state: State, event: ValidatedCaptureEvent): IngestionOutcome {
    const prior = state.records.get(event.eventId);
    if (prior && prior.fingerprint !== event.fingerprint) return 'conflict';
    if (prior?.outcome === 'applied' || prior?.outcome === 'duplicate') return 'duplicate';
    if (!prior && state.records.size >= this.capacity) return 'capacity';

    const outcome = this.project(state, event);
    state.records.set(event.eventId, Object.freeze({ fingerprint: event.fingerprint, outcome }));
    return outcome;
  }

  private project(state: State, event: ValidatedCaptureEvent): IngestionOutcome {
    const ordering = state.versions.get(event.aggregateId);
    const current = ordering?.current;
    if (current !== undefined && event.aggregateVersion < current) {
      return state.projection.fork().apply(event.application) === 'conflict' ? 'conflict' : 'stale';
    }
    if (current === undefined && event.previousAggregateVersion !== null) return 'unresolved-gap';
    if (current !== undefined && event.aggregateVersion > current &&
        event.previousAggregateVersion !== current) return 'unresolved-gap';
    if (current === event.aggregateVersion && event.previousAggregateVersion !== ordering?.predecessor) {
      return 'conflict';
    }
    // Probe on a detached projection. A new application cannot reuse the current
    // aggregate version, even if its Capture revision sequence is otherwise valid.
    const trial = state.projection.fork();
    const result = trial.apply(event.application);
    if (result === 'applied') {
      if (current === event.aggregateVersion) return 'conflict';
      state.projection = trial;
      state.versions.set(event.aggregateId, {
        current: event.aggregateVersion, predecessor: event.previousAggregateVersion,
      });
      return 'applied';
    }
    if (result === 'duplicate') {
      if (current !== event.aggregateVersion) return 'conflict';
      state.projection = trial;
      return 'duplicate';
    }
    if (result === 'revision-gap' || result === 'unknown-observation') return 'unresolved-gap';
    if (result === 'after-cutoff' || result === 'conflict') return result;
    return 'rejected';
  }

  process(event: ValidatedCaptureEvent): IngestionOutcome {
    if (this.processing) return 'failed';
    this.processing = true;
    try {
      const draft: State = {
        projection: this.active.projection.fork(),
        records: new Map(this.active.records),
        versions: new Map(this.active.versions),
      };
      const outcome = this.stage(draft, event);
      if (outcome === 'applied') this.beforePublish?.();
      this.active = draft;
      return outcome;
    } catch {
      return 'failed';
    } finally {
      this.processing = false;
    }
  }

  rebuild(events: readonly ValidatedCaptureEvent[]): ReplayResult {
    if (this.processing) return { replaced: false, outcomes: ['failed'] };
    this.processing = true;
    const outcomes: IngestionOutcome[] = [];
    try {
      const draft = this.empty();
      for (const event of events) {
        const outcome = this.stage(draft, event);
        outcomes.push(outcome);
        if (outcome !== 'applied' && outcome !== 'duplicate') return { replaced: false, outcomes };
      }
      this.beforePublish?.();
      this.active = draft;
      return { replaced: true, outcomes };
    } catch {
      return { replaced: false, outcomes: [...outcomes, 'failed'] };
    } finally {
      this.processing = false;
    }
  }

  effective(observationId: string) { return this.active.projection.effective(observationId); }
}
