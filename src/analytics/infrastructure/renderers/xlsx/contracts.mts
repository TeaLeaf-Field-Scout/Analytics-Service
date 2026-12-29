export interface Metrics {
  totalObservations: number;
  verified: number;
  awaitingReview: number;
  flagged: number;
  countsByStatus: { correction_requested: number };
  expertReferrals: number;
  confirmedDiagnoses: number;
  verificationRatePercent: number;
}
export interface EstateRow extends Metrics { id: string; name: string }
export interface Metadata {
  classification: 'synthetic';
  generatedAt: string;
  freshnessAt: string | null;
  authorizedDivisionsOnly?: true;
  snapshotId: string;
  asOf: string;
  timezone: 'Asia/Colombo';
  filters: string;
  estateIds: readonly string[];
  divisionIds: readonly string[];
}
export interface EstateDataset { meta: Metadata; rows: readonly EstateRow[]; totals: Metrics }
export interface Artifact {
  buffer: Uint8Array;
  format: 'pdf';
  bytes: number;
  sha256: string;
  pageCount: number;
  rowCount: number;
  generatedAt: string;
  snapshotId: string;
}
export type RenderFailure = 'INVALID_DATASET' | 'LIMIT_EXCEEDED' | 'RENDER_FAILED';
export interface PdfRenderer { render(dataset: EstateDataset): Promise<Artifact> }
