import type { EstateDataset, RenderFailure } from './contracts.mjs';
export type { EstateDataset, RenderFailure };

export interface XlsxArtifact {
  buffer: Buffer;
  format: 'xlsx';
  bytes: number;
  sha256: string;
  worksheetCount: number;
  rowCount: number;
  generatedAt: string;
  snapshotId: string;
}
export interface XlsxRenderer {
  render(dataset: EstateDataset): Promise<XlsxArtifact>;
}
