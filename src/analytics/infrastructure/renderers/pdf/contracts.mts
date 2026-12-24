import type { EstateDataset } from '../../../application/estate-export-contract.js';
export type { EstateDataset, EstateRow, Metadata, Metrics } from '../../../application/estate-export-contract.js';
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
