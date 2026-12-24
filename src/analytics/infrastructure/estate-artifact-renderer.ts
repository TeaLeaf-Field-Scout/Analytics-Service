import type { ExportFormat, RenderedArtifact } from '../application/estate-export.js';
import type { EstateDataset } from '../application/estate-export-contract.js';
import { ReportError } from '../application/report-query.js';
import { AlternativePdfRenderer } from './renderers/pdf/renderer.mjs';
import { SheetJsRenderer } from './renderers/xlsx/renderer.mjs';

export class EstateArtifactRenderer {
  private readonly pdf = new AlternativePdfRenderer();
  private readonly xlsx = new SheetJsRenderer();

  async render(format: ExportFormat, dataset: EstateDataset): Promise<RenderedArtifact> {
    if (format === 'pdf' && dataset.rows.some(row => !/^[\x20-\x7E\u00A1-\u00AC\u00AE-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D]+$/u.test(row.name))) {
      throw new ReportError(422, 'UNSUPPORTED_EXPORT_TEXT', 'The selected format cannot represent the report text.');
    }
    try {
      return await (format === 'pdf' ? this.pdf : this.xlsx).render(dataset);
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'LIMIT_EXCEEDED') {
        throw new ReportError(422, 'EXPORT_LIMIT_EXCEEDED', 'The report exceeds the export limit.');
      }
      throw new ReportError(500, 'INTERNAL_ERROR', 'The report could not be rendered.');
    }
  }
}
