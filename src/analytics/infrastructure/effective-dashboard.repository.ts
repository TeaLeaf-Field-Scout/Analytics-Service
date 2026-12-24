import type { ReportDataset, ReportObservation, ReportReadRequest } from '../application/analytics.repository.js';
import type { ExactDashboardRepository } from '../application/exact-dashboard.service.js';
import { ReportError } from '../application/report-query.js';
import type { SyntheticCaptureApplication } from '../domain/effective-revision.js';
import { SYNTHETIC_CAPTURE_PRODUCER, SyntheticCaptureIngestion } from '../application/synthetic-capture-ingestion.js';
import { InMemoryCaptureInbox } from './in-memory-capture-inbox.js';

type FixtureDivision = ReportDataset['divisions'][number];

/** Fixture-only application evidence. Never obtained from the HTTP request. */
export interface FixtureCaptureDelivery {
  readonly evidence: SyntheticCaptureApplication;
  readonly aggregateVersion: number;
  readonly previousAggregateVersion: number;
}

const FIXTURE_ORIGINAL_AGGREGATE_VERSION = 10;

export interface SyntheticDashboardEvidence {
  original(row: ReportObservation, division: FixtureDivision): SyntheticCaptureApplication;
  applications(original: SyntheticCaptureApplication): readonly FixtureCaptureDelivery[];
}

export class PracticeDashboardEvidence implements SyntheticDashboardEvidence {
  original(row: ReportObservation, division: FixtureDivision): SyntheticCaptureApplication {
    return {
      provenance: 'synthetic-capture',
      kind: 'original-finalized',
      evidenceId: JSON.stringify(['fixture-original', row.id]),
      observationId: row.id,
      revisionId: JSON.stringify(['fixture-revision-one', row.id]),
      revisionNumber: 1,
      previousRevisionId: null,
      estateId: division.estateId,
      divisionId: row.divisionId,
      capturedAt: row.capturedAt,
      appliedAt: row.capturedAt,
      suspectedDiseaseId: row.suspectedDiseaseId,
    };
  }

  applications(original: SyntheticCaptureApplication): readonly FixtureCaptureDelivery[] {
    if (original.observationId !== 'obs-01') return [];
    return [{
      aggregateVersion: 27,
      previousAggregateVersion: FIXTURE_ORIGINAL_AGGREGATE_VERSION,
      evidence: {
        ...original,
        kind: 'correction-applied',
        evidenceId: 'synthetic-capture-apply-obs-01-two',
        revisionId: 'synthetic-capture-revision-obs-01-two',
        revisionNumber: 2,
        previousRevisionId: original.revisionId,
        suspectedDiseaseId: 'disease-01',
        appliedAt: '2026-10-24T14:00:00Z',
      },
    }];
  }
}

function fixtureEnvelope(evidence: SyntheticCaptureApplication, aggregateVersion: number, predecessor: number | null) {
  return {
    eventId: evidence.evidenceId,
    eventType: evidence.kind === 'original-finalized'
      ? 'capture.observation.submitted.v1' : 'capture.revision.applied.v1',
    eventVersion: 1,
    occurredAt: evidence.appliedAt,
    correlationId: evidence.evidenceId,
    aggregateId: evidence.observationId,
    aggregateVersion,
    payload: {
      observationId: evidence.observationId,
      revisionId: evidence.revisionId,
      revisionNumber: evidence.revisionNumber,
      previousRevisionId: evidence.previousRevisionId,
      previousAggregateVersion: predecessor,
      estateId: evidence.estateId,
      divisionId: evidence.divisionId,
      capturedAt: evidence.capturedAt,
      suspectedDiseaseId: evidence.suspectedDiseaseId,
    },
  };
}

export class EffectiveDashboardRepository implements ExactDashboardRepository {
  constructor(
    private readonly fixture: ExactDashboardRepository,
    private readonly evidence: SyntheticDashboardEvidence,
  ) {}

  exactPairCatalogue(workspaceId: string) {
    return this.fixture.exactPairCatalogue(workspaceId);
  }

  async readReports(request: ReportReadRequest): Promise<ReportDataset> {
    if (request.scope.kind !== 'exact-dashboard') {
      throw new ReportError(403, 'FORBIDDEN', 'Synthetic revision reporting requires exact Dashboard scope.');
    }
    const dataset = await this.fixture.readReports(request);
    const cutoff = Date.parse(dataset.snapshot.asOf ?? '');
    const ingestion = new SyntheticCaptureIngestion(new InMemoryCaptureInbox(cutoff));
    const divisions = new Map(dataset.divisions.map(row => [row.id, row]));
    const diseases = new Set(dataset.catalog.map(row => row.id));
    const pairs = request.scope.pairs;
    const observations = dataset.observations.flatMap(row => {
      const division = divisions.get(row.divisionId);
      if (!division || !pairs.some(pair => pair.estateId === division.estateId && pair.divisionId === division.id)) {
        return [];
      }
      const initial = this.evidence.original(row, division);
      if (initial.observationId !== row.id || initial.estateId !== division.estateId ||
          initial.divisionId !== division.id || initial.capturedAt !== row.capturedAt ||
          initial.provenance !== 'synthetic-capture' ||
          ingestion.ingest(SYNTHETIC_CAPTURE_PRODUCER, fixtureEnvelope(initial, FIXTURE_ORIGINAL_AGGREGATE_VERSION, null)) !== 'applied') {
        throw new ReportError(503, 'ANALYTICS_UNAVAILABLE', 'Synthetic observation finalization is unavailable.');
      }
      // The fixture supplies stable delivery versions, independently of revision numbers.
      for (const { evidence: applied, aggregateVersion, previousAggregateVersion } of this.evidence.applications(initial)) {
        if (applied.provenance === 'synthetic-capture' && applied.kind === 'correction-applied' &&
            applied.observationId === row.id &&
            (applied.suspectedDiseaseId === null || diseases.has(applied.suspectedDiseaseId))) {
          ingestion.ingest(SYNTHETIC_CAPTURE_PRODUCER, fixtureEnvelope(applied, aggregateVersion, previousAggregateVersion));
        }
      }
      const effective = ingestion.effective(row.id);
      if (!effective) throw new ReportError(503, 'ANALYTICS_UNAVAILABLE', 'Synthetic effective observation is unavailable.');
      // The existing review and diagnosis facts keep their own lifecycles.
      return [Object.freeze({ ...row, suspectedDiseaseId: effective.suspectedDiseaseId })];
    });
    return Object.freeze({ ...dataset, observations: Object.freeze(observations) });
  }
}
