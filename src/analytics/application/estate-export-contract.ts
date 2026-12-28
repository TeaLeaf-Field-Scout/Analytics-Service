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
  authorizedDivisionsOnly?: true;
  generatedAt: string;
  freshnessAt: string | null;
  snapshotId: string;
  asOf: string;
  timezone: 'Asia/Colombo';
  filters: string;
  estateIds: readonly string[];
  divisionIds: readonly string[];
}
export interface EstateDataset { meta: Metadata; rows: readonly EstateRow[]; totals: Metrics }
