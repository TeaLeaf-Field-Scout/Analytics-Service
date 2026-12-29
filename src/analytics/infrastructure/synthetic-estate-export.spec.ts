import { read } from 'xlsx';
import { PDFDocument, PDFPage } from '@pdfme/pdf-lib';
import type { EstateDataset } from '../application/estate-export-contract.js';
import { EstateArtifactRenderer } from './estate-artifact-renderer.js';
import { AlternativePdfRenderer } from './renderers/pdf/renderer.mjs';
import { SheetJsRenderer } from './renderers/xlsx/renderer.mjs';
import { limits as workbookLimits } from './renderers/xlsx/validation.mjs';
import { makeWorkbook } from './renderers/xlsx/workbook.mjs';
import { createSyntheticEstateExport, syntheticEstateExportEnabled } from './synthetic-estate-export.js';

const enabled = {
  NODE_ENV: 'test',
  ANALYTICS_SYNTHETIC_EXACT_DASHBOARD: 'true',
  ANALYTICS_SYNTHETIC_EXACT_ESTATE_EXPORT: 'true',
};
const credential = 'Bearer phase2h-allow';

function sample(name = 'Authorized estate'): EstateDataset {
  const totals = {
    totalObservations: 4, verified: 1, awaitingReview: 2, flagged: 1, confirmedDiagnoses: 1,
    verificationRatePercent: 25, expertReferrals: 0, countsByStatus: { correction_requested: 1 },
  };
  return {
    totals, rows: [{ id: 'est-01', name, ...totals }],
    meta: {
      classification: 'synthetic', generatedAt: '2026-12-01T00:00:00Z', freshnessAt: null,
      snapshotId: 'practice-v1', asOf: '2026-10-24T15:00:00Z', timezone: 'Asia/Colombo',
      filters: 'Authorized Division scope only', estateIds: ['est-01'], divisionIds: ['div-01'],
    },
  };
}

it('serializes the protected report snapshot format using the existing PDF renderer', async () => {
  const source = sample();
  const snapshotId = 'estate-' + 'a'.repeat(43);
  const drawText = vi.spyOn(PDFPage.prototype, 'drawText');
  try {
    const result = await new AlternativePdfRenderer().render({
      ...source, meta: { ...source.meta, snapshotId, authorizedDivisionsOnly: true },
    });
    expect(result.snapshotId).toBe(snapshotId);
    const pdf = await PDFDocument.load(result.buffer);
    expect(pdf.getTitle()).toBe('Synthetic Estate Overview Report');
    expect(pdf.getPageCount()).toBe(result.pageCount);
    const text = drawText.mock.calls.map(([line]) => line).join(' ');
    expect(text).toContain('Authorized Division totals');
    expect(text).toContain('Synthetic scope: est-01 | Divisions: div-01');
    expect(text).not.toMatch(/Overall total|div-02/);
  } finally { drawText.mockRestore(); }
});

it('preserves protected workbook scope, numeric cells and literal Unicode formula-like labels', async () => {
  const source = sample('=SUM(1,2) සිංහල தமிழ்');
  const snapshotId = 'estate-' + 'a'.repeat(43);
  const result = await new SheetJsRenderer().render({
    ...source, meta: { ...source.meta, snapshotId, authorizedDivisionsOnly: true },
  });
  const workbook = read(result.buffer, { type: 'array', bookFiles: true });
  expect(workbook.SheetNames).toEqual(['Summary', 'Estate Overview', 'Filters and metadata']);
  const sheet = workbook.Sheets['Estate Overview'];
  expect(sheet.B3).toMatchObject({ t: 's', v: '=SUM(1,2) සිංහල தமிழ்' });
  expect(sheet.B3.f).toBeUndefined();
  expect(sheet.C3).toMatchObject({ t: 'n', v: 4 });
  expect(sheet.B4.v).toBe('Authorized Division totals');
  expect(workbook.Sheets['Filters and metadata'].B7.v).toBe('div-01');
  expect(workbook.Sheets['Filters and metadata'].B8.v).toBe(snapshotId);
  expect(workbook.Workbook?.Sheets?.some(sheet => sheet.Hidden)).toBe(false);
  const packageFiles = (workbook as { keys?: string[] }).keys ?? [];
  expect(packageFiles.length).toBeGreaterThan(0);
  expect(packageFiles.join(' ')).not.toMatch(/externalLinks|connections\.xml|vbaProject/i);
});

describe('Internal synthetic export configuration', () => {
  it('requires an explicit opt-in independent of Dashboard enablement', () => {
    const off = { ...enabled, ANALYTICS_SYNTHETIC_EXACT_ESTATE_EXPORT: undefined };
    expect(syntheticEstateExportEnabled(off)).toBe(false);
    expect(() => createSyntheticEstateExport(off)).toThrow('disabled');
  });

  it.each([
    ['production', { NODE_ENV: 'production' }],
    ['PostgreSQL data source', { ANALYTICS_DATA_SOURCE: 'postgres' }],
    ['database enablement', { ANALYTICS_DB_ENABLED: 'true' }],
    ['isolated PostgreSQL profile', { ANALYTICS_POSTGRES_PROFILE: 'pg17-isolated' }],
    ['independent export trial', { ANALYTICS_EXPORT_TRIAL: 'true' }],
    ['independent export mode', { ANALYTICS_EXPORT_LOCAL: 'true' }],
    ['Dashboard isolation disabled', { ANALYTICS_SYNTHETIC_EXACT_DASHBOARD: 'false' }],
  ] as const)('rejects %s at factory creation', (_label, values) => {
    expect(() => createSyntheticEstateExport({ ...enabled, ...values })).toThrow();
  });

  it.each(['pdf', 'xlsx'] as const)('creates authorized %s bytes through the internal factory', async format => {
    const service = createSyntheticEstateExport(enabled);
    const input = { format, filters: { estateId: 'est-01', period: '90' } };
    const proof = await service.issue(input, credential);
    const result = await service.export({ ...input, ...proof }, credential);
    if (!result) throw new Error('Expected an audited artifact');
    expect(result.headers['Cache-Control']).toBe('private, no-store');
    expect(result.headers['Content-Length']).toBe(String(result.bytes.length));
    expect(result.headers['Content-Disposition']).toMatch(new RegExp('^attachment; filename="estate-overview-\\d{8}\\.' + format + '"$'));
    expect(result.headers['Content-Type']).toBe(format === 'pdf' ? 'application/pdf'
      : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    if (format === 'pdf') {
      expect(Buffer.from(result.bytes.subarray(0, 5)).toString('ascii')).toBe('%PDF-');
    } else {
      const book = read(result.bytes, { type: 'array' });
      expect(book.SheetNames).toEqual(['Summary', 'Estate Overview', 'Filters and metadata']);
      const metadata = book.Sheets['Filters and metadata'];
      expect(metadata.B5.v).toContain('Authorized Division scope only');
      expect(metadata.B6.v).toBe('est-01');
      expect(metadata.B7.v).toBe('div-01');
      const table = book.Sheets['Estate Overview'];
      expect(table.A3.v).toBe('est-01');
      expect(table.A4?.v ?? '').toBe('');
      expect(table.C3.t).toBe('n');
      expect(table.C3.v).toBeGreaterThan(0);
    }
  });

  it('does not treat a Dashboard fixture credential as an export grant', async () => {
    const service = createSyntheticEstateExport(enabled);
    await expect(service.issue({ format: 'pdf' }, 'Bearer phase2c-allow')).rejects.toMatchObject({ status: 403 });
  });
});

describe('Reused Estate rendering security', () => {
  it.each(['=1+1', '+1', '-1', '@SUM(1)', '\t=1'] as const)(
    'writes %j as literal spreadsheet text and preserves actual numeric cells',
    async value => {
      const artifact = await new EstateArtifactRenderer().render('xlsx', sample(value));
      const sheet = read(artifact.buffer, { type: 'array' }).Sheets['Estate Overview'];
      expect(sheet.B3).toMatchObject({ t: 's', v: value });
      expect(sheet.B3).not.toHaveProperty('f');
      expect(sheet.B3).not.toHaveProperty('l');
      expect(sheet.C3).toMatchObject({ t: 'n', v: 4 });
      expect(sheet.J3).toMatchObject({ t: 'n', v: 0.25 });
      expect(makeWorkbook(sample(value)).Sheets['Estate Overview']).not.toHaveProperty('!rows');
    },
  );

  it('rejects unsupported PDF characters with a safe error', async () => {
    await expect(new EstateArtifactRenderer().render('pdf', sample('Estate \u6c34')))
      .rejects.toMatchObject({ status: 422, code: 'UNSUPPORTED_EXPORT_TEXT' });
  });

  it('carries forward row, workbook cell/text and post-serialization size limits', async () => {
    const data = sample();
    const renderer = new EstateArtifactRenderer();
    const overRows = { ...data, rows: Array.from({ length: 201 }, () => data.rows[0]) };
    await expect(renderer.render('pdf', overRows)).rejects.toMatchObject({ code: 'EXPORT_LIMIT_EXCEEDED' });
    await expect(renderer.render('xlsx', overRows)).rejects.toMatchObject({ code: 'EXPORT_LIMIT_EXCEEDED' });
    await expect(renderer.render('xlsx', sample('x'.repeat(201))))
      .rejects.toMatchObject({ code: 'EXPORT_LIMIT_EXCEEDED' });
    expect(workbookLimits).toMatchObject({ cells: 2200, finalBytes: 512 * 1024, concurrent: 2 });
    await expect(new SheetJsRenderer({ maxBytes: 1 }).render(data)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
    await expect(new AlternativePdfRenderer({ maxBytes: 1 }).render(data)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
  });
});
