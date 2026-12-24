import type { EstateDataset } from './estate-export-contract.js';
import type { AnalyticsRepository, AnalyticsScope, ReportDataset } from './analytics.repository.js';
import { estateOverview } from './overview-reports.js';
import { createReportContext } from './report-populations.js';
import { parseReportQuery, ReportError, type ReportQueryDto } from './report-query.js';

export type ExportScope = Extract<AnalyticsScope, { kind: 'authorized' }> & { divisionIds: readonly string[] };
export interface TrialActor { id: string; scope: ExportScope }
export type ExportFormat = 'pdf' | 'xlsx';
export interface RenderedArtifact {
  buffer: Uint8Array; bytes: number; rowCount: number; sha256: string;
}
interface Ports {
  issue(binding: string): string;
  validate(token: string, binding: string): void;
  render(format: ExportFormat, dataset: EstateDataset): Promise<RenderedArtifact>;
  audit(actor: TrialActor, data: AuditMetadata): Promise<void>;
}
export interface AuditMetadata {
  format: ExportFormat;
  appliedFilters: Record<string, string>;
  snapshotVersion: string;
  reportAsOf: string;
  sourceFreshnessAt: string | null;
  generatedAt: string;
  rowCount: number;
  artifactBytes: number;
  artifactSha256: string;
  correlationId: string;
}

const filterKeys = ['estateId','divisionId','diseaseId','query','period','from','to','sort','direction'];
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const invalid = (message = 'Invalid export request.') => new ReportError(400, 'VALIDATION_ERROR', message);
const expired = () => new ReportError(409, 'SNAPSHOT_EXPIRED', 'The displayed report changed or expired.');
function applied(query: ReportQueryDto): Record<string,string> {
  const entries = {
    estateId: query.estateId, divisionId: query.divisionId, diseaseId: query.diseaseId,
    period: query.period, from: query.dates?.from, to: query.dates?.to,
    sort: query.sort, direction: query.direction,
  };
  return Object.fromEntries(Object.entries(entries).filter((entry): entry is [string,string] => entry[1] !== undefined));
}
function validateScope(actor: TrialActor, query: ReportQueryDto) {
  const { estateIds, divisionIds } = actor.scope;
  if (!estateIds.length || !divisionIds.length ||
    (query.estateId && !estateIds.includes(query.estateId)) ||
    (query.divisionId && !divisionIds.includes(query.divisionId)))
    throw new ReportError(403, 'FORBIDDEN', 'The requested scope is not authorized.');
}
function project(dataset: ReportDataset, actor: TrialActor, query: ReportQueryDto) {
  const context = createReportContext(dataset, actor.scope, query);
  if (query.estateId && query.divisionId && !context.divisions.some(d => d.id === query.divisionId && d.estateId === query.estateId))
    throw new ReportError(403, 'FORBIDDEN', 'The requested scope is not authorized.');
  const report = estateOverview(context, query);
  if (!dataset.cursorRevision || !report.meta.demo) throw new ReportError(503, 'EXPORT_UNAVAILABLE', 'The synthetic report is unavailable.');
  const filters = applied(query);
  const binding = JSON.stringify(['estate-overview',actor.id,actor.scope,filters,query.query || '',report.meta.snapshotId,dataset.cursorRevision]);
  return { report, binding, filters, context };
}

export class EstateExportService {
  private active = 0;
  private readonly admissions = new Map<string, number[]>();

  constructor(private readonly repository: AnalyticsRepository, private readonly ports: Ports) {}

  private async read(actor: TrialActor, query: ReportQueryDto) {
    validateScope(actor, query);
    const dataset = await this.repository.readReports({ scope: actor.scope, version: query.version, selection: query });
    return { ...project(dataset, actor, query), dataset };
  }

  async view(actor: TrialActor, raw: Record<string, unknown>) {
    const query = parseReportQuery('estates', raw);
    const { binding, report } = await this.read(actor, query);
    return { ...report, viewToken: this.ports.issue(binding) };
  }

  async export(actor: TrialActor, body: unknown, correlationId: string, cancelled: () => boolean) {
    if (!object(body) || Object.keys(body).some(key=>!['format','version','viewToken','filters'].includes(key))) throw invalid();
    const {format,version,viewToken,filters={}}=body;
    if ((format!=='pdf' && format!=='xlsx') || typeof viewToken!=='string' || viewToken.length > 512 ||
      typeof version!=='string' || !/^[A-Za-z0-9_-]{1,40}$/.test(version) || !object(filters) ||
      Object.keys(filters).some(key=>!filterKeys.includes(key))) throw invalid();
    const query = parseReportQuery('estates', {...filters,version});
    if (query.query) throw invalid('Division-name search is unavailable for export.');
    validateScope(actor, query);
    if (this.active >= 2) throw new ReportError(429, 'EXPORT_BUSY', 'Export is busy.');
    const now = Date.now();
    const admissions = (this.admissions.get(actor.id) ?? []).filter(at=>now-at<60_000);
    if (admissions.length >= 4) throw new ReportError(429, 'EXPORT_RATE_LIMITED', 'Export rate limit reached.');
    this.admissions.set(actor.id,[...admissions,now]);
    this.active++;
    try {
      const {report,binding,filters:normalized,dataset,context}=await this.read(actor,query);
      this.ports.validate(viewToken,binding);
      if (report.meta.snapshotId!==version) throw expired();
      if (!report.rows.length || (!report.totals.totalObservations && !report.totals.confirmedDiagnoses))
        throw new ReportError(422,'EXPORT_EMPTY','The report has no matching data.');
      if (report.rows.length>200) throw new ReportError(422,'EXPORT_LIMIT_EXCEEDED','The report exceeds the export limit.');
      if (cancelled()) return;
      const generatedAt=new Date().toISOString();
      const prepared:EstateDataset={
        rows:report.rows,totals:report.totals,
        meta:{classification:'synthetic',generatedAt,freshnessAt:dataset.snapshot.lastFullRefreshAt,
          snapshotId:report.meta.snapshotId,asOf:report.meta.asOf,timezone:'Asia/Colombo',
          filters:Object.entries(normalized).map(([key,value])=>key+'='+value).join(', '),
          estateIds:[...new Set(context.divisions.map(d=>d.estateId))].sort(),
          divisionIds:context.divisions.map(d=>d.id).sort()},
      };
      const artifact=await this.ports.render(format,prepared);
      if (cancelled()) return;
      await this.ports.audit({...actor,scope:{kind:'authorized',estateIds:prepared.meta.estateIds,divisionIds:prepared.meta.divisionIds}},{
        format,appliedFilters:normalized,snapshotVersion:prepared.meta.snapshotId,reportAsOf:prepared.meta.asOf,
        sourceFreshnessAt:prepared.meta.freshnessAt,generatedAt,rowCount:artifact.rowCount,
        artifactBytes:artifact.bytes,artifactSha256:artifact.sha256,correlationId,
      });
      return {format,artifact,generatedAt};
    } finally { this.active--; }
  }
}

