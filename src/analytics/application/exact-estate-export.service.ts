import { createHash, randomUUID } from 'node:crypto';
import type { ExactEstateReportProjection } from './exact-estate-report.service.js';
import type { ExactDashboardRepository } from './exact-dashboard.service.js';
import type { EstateDataset, Metrics } from './estate-export-contract.js';
import type { ExportFormat, RenderedArtifact } from './estate-export.js';
import {
  assertExactFilters, assertUnchangedAuthorization, evaluateDashboardAuthority,
  ESTATE_EXPORT_PERMISSION, REPORT_READ_PERMISSION, type AuthorizedPair, type DashboardAuthority,
} from './exact-pair-authorization.js';
import { estateOverview } from './overview-reports.js';
import { createReportContext } from './report-populations.js';
import { parseReportQuery, ReportError, type ReportQueryDto } from './report-query.js';

export interface SyntheticEstateAuditRecord {
  readonly actorId: string;
  readonly workspaceId: string;
  readonly exactPairs: readonly AuthorizedPair[];
  readonly format: ExportFormat;
  readonly snapshotId: string;
  readonly generatedAt: string;
  readonly correlationId: string;
  readonly rowCount: number;
  readonly artifactBytes: number;
  readonly artifactSha256: string;
  readonly event: 'ready_for_delivery';
  readonly view?: { readonly sessionId: string; readonly report: 'estates'; readonly filters: Readonly<Record<string, string | undefined>> };
}

export interface ExactEstateExportPorts {
  issue(binding: string): string;
  validate(proof: string, binding: string): void;
  render(format: ExportFormat, dataset: EstateDataset): Promise<RenderedArtifact>;
  commit(record: SyntheticEstateAuditRecord): Promise<void>;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

function invalid() {
  return new ReportError(400, 'VALIDATION_ERROR', 'Invalid export request.');
}

const filterKeys = ['estateId', 'divisionId', 'diseaseId', 'period', 'from', 'to', 'sort', 'direction', 'query'];
const maxBytes = { pdf: 2 * 1024 * 1024, xlsx: 512 * 1024 } as const;

function preparation(input: unknown, release: boolean, protectedFormats?: readonly ExportFormat[]) {
  if (!object(input) || Object.keys(input).some(key =>
    !(release ? ['format', 'filters', 'version', 'viewToken'] : ['format', 'filters']).includes(key)
  )) throw invalid();
  const { format, filters = {}, version, viewToken } = input;
  if ((format !== 'pdf' && format !== 'xlsx') || !object(filters) ||
      Object.keys(filters).some(key => !filterKeys.includes(key))) throw invalid();
  if (protectedFormats && !protectedFormats.includes(format)) throw invalid();
  const versionPattern = protectedFormats ? /^estate-[A-Za-z0-9_-]{43}$/ : /^[a-zA-Z0-9_-]{1,40}$/;
  if (release && (typeof version !== 'string' || !versionPattern.test(version) ||
      typeof viewToken !== 'string' || viewToken.length < 1 || viewToken.length > 512)) throw invalid();
  // All used query fields are validated by the existing report parser.
  const parsed = parseReportQuery('estates', { ...filters }, { opaqueScopeIds: true });
  if (parsed.query) throw invalid();
  const exportFormat: ExportFormat = format;
  return { format: exportFormat, parsed, normalized: normalize(parsed), version: version as string | undefined, viewToken: viewToken as string | undefined };
}

function normalize(parsed: ReportQueryDto) {
  return {
    estateId: parsed.estateId, divisionId: parsed.divisionId, diseaseId: parsed.diseaseId,
    period: parsed.period, from: parsed.dates?.from, to: parsed.dates?.to,
    sort: parsed.sort, direction: parsed.direction,
  };
}

function metrics(row: Metrics): Metrics {
  return {
    totalObservations: row.totalObservations, verified: row.verified,
    awaitingReview: row.awaitingReview, flagged: row.flagged,
    expertReferrals: row.expertReferrals, confirmedDiagnoses: row.confirmedDiagnoses,
    verificationRatePercent: row.verificationRatePercent,
    countsByStatus: { correction_requested: row.countsByStatus.correction_requested },
  };
}

export class ExactEstateExportService {
  private active = 0;
  private readonly admissions = new Map<string, number[]>();

  constructor(
    private readonly repository: ExactDashboardRepository,
    private readonly authority: DashboardAuthority,
    private readonly ports: ExactEstateExportPorts,
    private readonly enabled: () => boolean,
    private readonly visibleProjection?: ExactEstateReportProjection,
    private readonly protectedFormats: () => readonly ExportFormat[] = () => ['pdf'],
  ) {}

  private async authorize(credential: string | undefined, stage: 'read' | 'release') {
    if (!this.enabled()) throw new ReportError(503, 'EXPORT_UNAVAILABLE', 'Synthetic Estate export is disabled.');
    return evaluateDashboardAuthority(
      this.authority, credential, stage, workspace => this.repository.exactPairCatalogue(workspace), 'estate-export',
    );
  }

  private async prepare(
    initial: Awaited<ReturnType<typeof evaluateDashboardAuthority>>,
    request: ReturnType<typeof preparation>,
  ) {
    const { parsed, version } = request;
    assertExactFilters(initial.pairs, parsed);
    if (this.visibleProjection) {
      const projected = await this.visibleProjection.read(initial, parsed, version);
      return this.bindView(initial, request, projected.context, projected.report);
    }
    const scope = { kind: 'exact-dashboard', workspaceId: initial.workspaceId, pairs: initial.pairs } as const;
    const dataset = await this.repository.readReports({ scope, version, selection: parsed });
    if (!dataset.snapshot.demo || !dataset.snapshot.asOf) {
      throw new ReportError(503, 'EXPORT_UNAVAILABLE', 'The synthetic report is unavailable.');
    }
    const context = createReportContext(dataset, scope, parsed);
    const report = estateOverview(context, parsed);
    return this.bindView(initial, request, context, report);
  }

  private bindView(
    initial: Awaited<ReturnType<typeof evaluateDashboardAuthority>>,
    request: Pick<ReturnType<typeof preparation>, 'format' | 'normalized' | 'version'>,
    context: ReturnType<typeof createReportContext>,
    report: ReturnType<typeof estateOverview>,
  ) {
    const { format, normalized, version } = request;
    if (!report.rows.length || (!report.totals.totalObservations && !report.totals.confirmedDiagnoses)) {
      throw new ReportError(422, 'EXPORT_EMPTY', 'The report has no matching data.');
    }
    if (report.rows.length > 200) throw new ReportError(422, 'EXPORT_LIMIT_EXCEEDED', 'The report exceeds the export limit.');
    const pairs = context.divisions.map(d => ({ estateId: d.estateId, divisionId: d.id }));
    const rows = report.rows.map(row => ({ id: row.id, name: row.name, ...metrics(row) }));
    const totals = metrics(report.totals);
    const snapshotId = report.meta.snapshotId;
    const reportAsOf = context.meta.asOf;
    if (version !== undefined && version !== snapshotId) {
      throw new ReportError(409, 'SNAPSHOT_EXPIRED', 'The displayed report changed or expired.');
    }
    const binding = JSON.stringify([
      'synthetic-exact-estate-overview', [REPORT_READ_PERMISSION, ESTATE_EXPORT_PERMISSION], initial.binding,
      format, normalized, snapshotId, reportAsOf, pairs, rows, totals,
      ...(this.visibleProjection ? [report] : []),
    ]);
    return { binding, pairs, rows, totals, snapshotId, reportAsOf };
  }

  async issueForVisibleView(
    readAuthority: Awaited<ReturnType<typeof evaluateDashboardAuthority>>,
    query: ReportQueryDto,
    view: Awaited<ReturnType<ExactEstateReportProjection['read']>>,
    credential?: string,
  ) {
    if (!this.visibleProjection || query.query || !view.report.rows.length || view.report.rows.length > 200 ||
        (!view.report.totals.totalObservations && !view.report.totals.confirmedDiagnoses)) return;
    if (!this.enabled()) return;
    const authority = await evaluateDashboardAuthority(
      this.authority, credential, 'release', workspace => this.repository.exactPairCatalogue(workspace),
    );
    assertUnchangedAuthorization(readAuthority.reportBinding, authority.reportBinding);
    if (!authority.canExportEstate) return;
    const normalized = normalize(query);
    const proofs: Partial<Record<ExportFormat, string>> = {};
    for (const format of this.protectedFormats()) {
      const { binding } = this.bindView(
        { ...authority, binding: authority.exportBinding },
        { format, normalized, version: view.report.meta.snapshotId }, view.context, view.report,
      );
      proofs[format] = this.ports.issue(binding);
    }
    return proofs;
  }

  async issue(input: unknown, credential?: string) {
    const initial = await this.authorize(credential, 'read');
    const request = preparation(input, false, this.visibleProjection && this.protectedFormats());
    const view = await this.prepare(initial, request);
    const current = await this.authorize(credential, 'release');
    assertUnchangedAuthorization(initial.binding, current.binding);
    return { version: view.snapshotId, viewToken: this.ports.issue(view.binding) };
  }

  async export(input: unknown, credential?: string, cancelled = () => false, correlationId: string = randomUUID()) {
    const initial = await this.authorize(credential, 'read');
    const request = preparation(input, true, this.visibleProjection && this.protectedFormats());
    assertExactFilters(initial.pairs, request.parsed);
    if (cancelled()) return;
    if (this.active >= 2) throw new ReportError(429, 'EXPORT_BUSY', 'Export is busy.');
    const now = Date.now();
    for (const [key, times] of this.admissions) {
      if (times.every(time => now - time >= 60_000)) this.admissions.delete(key);
    }
    const key = JSON.stringify([initial.workspaceId, initial.actorId]);
    const recent = (this.admissions.get(key) ?? []).filter(time => now - time < 60_000);
    if (recent.length >= 4 || (!this.admissions.has(key) && this.admissions.size >= 128)) {
      throw new ReportError(429, 'EXPORT_RATE_LIMITED', 'Export rate limit reached.');
    }
    this.admissions.set(key, [...recent, now]);
    this.active++;
    try {
      const view = await this.prepare(initial, request);
      this.ports.validate(request.viewToken!, view.binding);
      if (cancelled()) return;
      const generatedAt = new Date().toISOString();
      const dataset: EstateDataset = {
        rows: view.rows, totals: view.totals,
        meta: {
          classification: 'synthetic', generatedAt, freshnessAt: null,
          ...(this.visibleProjection && { authorizedDivisionsOnly: true as const }),
          snapshotId: view.snapshotId, asOf: view.reportAsOf, timezone: 'Asia/Colombo',
          filters: 'Authorized Division scope only | ' + Object.entries(request.normalized)
            .filter(([, value]) => value !== undefined).map(([name, value]) => name + '=' + value).join(', '),
          estateIds: [...new Set(view.pairs.map(pair => pair.estateId))].sort(),
          divisionIds: [...new Set(view.pairs.map(pair => pair.divisionId))].sort(),
        },
      };
      const artifact = await this.ports.render(request.format, dataset);
      if (cancelled()) return;
      if (artifact.bytes !== artifact.buffer.byteLength || artifact.bytes < 1 ||
          artifact.bytes > maxBytes[request.format] || artifact.rowCount !== view.rows.length) {
        throw new ReportError(422, 'EXPORT_LIMIT_EXCEEDED', 'The report exceeds the export limit.');
      }
      const signature = request.format === 'pdf' ? '%PDF-' : 'PK\x03\x04';
      if (this.visibleProjection && Buffer.from(artifact.buffer.subarray(0, signature.length)).toString('latin1') !== signature) {
        throw new ReportError(500, 'INTERNAL_ERROR', 'The report could not be rendered.');
      }
      // Copy bytes before awaited boundaries. A renderer cannot later mutate the
      // artifact that was audited, even if it retained its original buffer.
      const bytes = new Uint8Array(artifact.buffer);
      const digest = createHash('sha256').update(bytes).digest('hex');
      const beforeAudit = await this.authorize(credential, 'release');
      assertUnchangedAuthorization(initial.binding, beforeAudit.binding);
      this.ports.validate(request.viewToken!, view.binding);
      if (cancelled()) return;
      await this.ports.commit({
        actorId: initial.actorId, workspaceId: initial.workspaceId,
        exactPairs: view.pairs, format: request.format, snapshotId: view.snapshotId,
        generatedAt, correlationId, rowCount: view.rows.length, artifactBytes: bytes.byteLength,
        artifactSha256: digest, event: 'ready_for_delivery',
        ...(this.visibleProjection && { view: { sessionId: initial.sessionId, report: 'estates' as const, filters: request.normalized } }),
      });
      const beforeRelease = await this.authorize(credential, 'release');
      assertUnchangedAuthorization(initial.binding, beforeRelease.binding);
      this.ports.validate(request.viewToken!, view.binding);
      if (cancelled()) return;
      const date = generatedAt.slice(0, 10).replaceAll('-', '');
      return {
        bytes,
        headers: {
          'Content-Type': request.format === 'pdf' ? 'application/pdf'
            : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename="estate-overview-' + date + '.' + request.format + '"',
          'Content-Length': String(bytes.byteLength),
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
          'x-correlation-id': correlationId,
        },
      };
    } finally {
      this.active--;
    }
  }
}
