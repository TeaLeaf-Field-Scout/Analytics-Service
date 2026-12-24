import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { AuditMetadata, ExportFormat, TrialActor } from '../application/estate-export.js';
import type { EstateDataset } from '../application/estate-export-contract.js';
import { ReportError } from '../application/report-query.js';
import { reportingTarget, reportingAuditMarker, reportingAuditMarkerSql } from '../../database/database.config.js';
import { ExportMode, trialMarker } from './export-mode.js';
import { EstateArtifactRenderer } from './estate-artifact-renderer.js';

export class ExportAdapters {
  private readonly renderer = new EstateArtifactRenderer();
  constructor(private readonly mode: ExportMode) {}
  issue(binding: string) { return this.mode.issue(binding); }
  validate(token: string,binding: string) { this.mode.validate(token,binding); }
  render(format: ExportFormat, dataset: EstateDataset) {
    return this.renderer.render(format, dataset);
  }

  async audit(actor: TrialActor,data: AuditMetadata) {
    const unavailable=()=>new ReportError(503,'AUDIT_UNAVAILABLE','The audit could not be recorded.');
    if (!this.mode.writerConfig) throw unavailable();
    const scope={estateIds:actor.scope.estateIds,divisionIds:actor.scope.divisionIds};
    const client=new pg.Client({...this.mode.writerConfig, application_name:'tealeaf-p253-audit',idle_in_transaction_session_timeout:4000});
    let lost=false;
    let begun=false;
    let commitInFlight=false;
    client.on('error',()=>{lost=true;});
    try {
      await client.connect();
      const { rows:[identity] }=await client.query(
        "SELECT current_database() db, current_user role, current_setting('server_version_num') version, shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()),'pg_database') marker");
      const local=reportingTarget(process.env);
      const validMarker=local
        ? (await client.query('SELECT '+reportingAuditMarkerSql+' marker')).rows[0]?.marker===reportingAuditMarker
        : identity?.marker===trialMarker;
      if (!validMarker || identity?.db!==this.mode.writerConfig.database ||
          identity.role!==this.mode.writerConfig.user || !this.mode.acceptsWriterVersion(identity.version)) throw unavailable();
      await client.query('BEGIN');
      begun=true;
      await drizzle(client).execute(sql`
        INSERT INTO analytics_reporting.export_events
           (export_id, actor_kind, report_kind, format, event_kind, applied_filters, effective_scope,
            snapshot_version, report_as_of, source_freshness_at, generated_at, row_count, artifact_bytes, artifact_sha256, correlation_id)
        VALUES (${randomUUID()},'synthetic','estate-overview',${data.format},'ready_for_delivery',
            ${JSON.stringify(data.appliedFilters)}::jsonb,${JSON.stringify(scope)}::jsonb,${data.snapshotVersion},
            ${data.reportAsOf},${data.sourceFreshnessAt},${data.generatedAt},${data.rowCount},${data.artifactBytes},
            ${data.artifactSha256},${data.correlationId})`);
      if (lost) throw unavailable();
      commitInFlight=true;
      const result=await client.query('COMMIT');
      commitInFlight=false;
      if (result.command!=='COMMIT') throw unavailable();
    } catch (error) {
      if (begun && !lost && !commitInFlight) await client.query('ROLLBACK').catch(()=>undefined);
      const code=error && typeof error==='object' && 'code' in error && typeof error.code==='string'?error.code:'';
      if (commitInFlight && (lost || !/^[A-Z0-9]{5}$/.test(code) || /^(08|57P0)/.test(code))) {
        throw new ReportError(503,'AUDIT_COMMIT_UNCERTAIN','The audit outcome could not be confirmed.');
      }
      throw unavailable();
    } finally {
      await client.end().catch(()=>undefined);
    }
  }
}

