import type {
  Case,
  Diagnosis,
  DiseaseCatalogEntry,
  Division,
  Estate,
  ExpertReferral,
  Observation,
  ObservationReviewStatus,
} from '../domain/analytics.models.js';

import type { AuthorizedPair } from './exact-pair-authorization.js';

export const ANALYTICS_REPOSITORY = Symbol('ANALYTICS_REPOSITORY');
export const ANALYTICS_LOCAL_SCOPE = Symbol('ANALYTICS_LOCAL_SCOPE');

export type AnalyticsScope =
  | { readonly kind: 'fixture-only' }
  | { readonly kind: 'exact-dashboard'; readonly workspaceId: string; readonly pairs: readonly AuthorizedPair[] }
  | { readonly kind: 'local-practice-postgres' }
  | {
      readonly kind: 'authorized';
      readonly estateIds: readonly Estate['id'][];
      readonly divisionIds?: readonly Division['id'][];
    };

/** Validated, inclusive Asia/Colombo calendar dates (YYYY-MM-DD). */
export interface ReportingDateRange {
  readonly from: string;
  readonly to: string;
}

export interface DashboardReadRequest {
  readonly scope: AnalyticsScope;
  readonly period?: ReportingDateRange;
  readonly version?: string;
}

export interface DashboardDataset {
  readonly observations: readonly Observation[];
  readonly diagnoses: readonly Diagnosis[];
  readonly snapshot: {
    readonly version: string;
    readonly demo: boolean;
    readonly asOf: string | null;
    readonly checkedAt: string | null;
    readonly lastFullRefreshAt: string | null;
  };
}

export interface AnalyticsRepository {
  readDashboard(request: DashboardReadRequest): Promise<DashboardDataset>;
  readReports(request: ReportReadRequest): Promise<ReportDataset>;
}

export interface ReportReadRequest extends Pick<
  DashboardReadRequest,
  'scope' | 'version'
> {
  readonly selection?: {
    readonly estateId?: string;
    readonly divisionId?: string;
    readonly period: '7' | '30' | '90' | 'custom';
    readonly dates?: ReportingDateRange;
  };
}

export interface ReportDataset extends DashboardDataset {
  readonly cursorRevision?: string;
  readonly estates: readonly Estate[];
  readonly divisions: readonly Division[];
  readonly catalog: readonly DiseaseCatalogEntry[];
  readonly observations: readonly ReportObservation[];
  readonly diagnoses: readonly ReportDiagnosis[];
  readonly referrals: readonly ReportReferral[];
  readonly cases?: readonly Case[];
  readonly reviewHistory: readonly ReviewEvent[];
  readonly sources: readonly SourceFreshness[];
  readonly refreshSchedule: {
    readonly frequency: string;
    readonly localTime: string;
    readonly timezone: string;
  } | null;
}

export interface ReportObservation extends Observation {
  readonly suspectedDiseaseId: string | null;
  readonly capturedAt: string;
}

export type ReportDiagnosis =
  | Extract<Diagnosis, { status: 'pending' }>
  | (Extract<Diagnosis, { status: 'confirmed' }> & {
      readonly confirmedAt: string;
    });

export interface ReportReferral extends ExpertReferral {
  readonly caseId: string | null;
  readonly awaitingDiagnosis?: boolean;
}

export interface ReviewEvent {
  readonly observationId: string;
  readonly sequence: number;
  readonly effectiveOn: string;
  readonly status: ObservationReviewStatus;
  readonly correctionApprovalPending: boolean;
}

export interface SourceFreshness {
  readonly id: string;
  readonly name: string;
  readonly updatedAt: string | null;
  readonly expectedDueAt: string | null;
  readonly frequency: string | null;
}
