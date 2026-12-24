import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { issueEstateProof, validateEstateProof } from './estate-view-proof.js';
import pg from 'pg';
import { reportingTarget, reportingAuditMarker, reportingAuditMarkerSql } from '../../database/database.config.js';
import { acceptsPostgresVersion, assertIsolatedPostgresRuntime, postgresVersionPolicy, type PostgresVersionPolicy } from '../../database/postgres-version-policy.mjs';
import type { TrialActor } from '../application/estate-export.js';
import { ReportError } from '../application/report-query.js';

export const trialMarker='tealeaf disposable historical migration phase 2.5.2';
const actorTable=[
  {id:'trial-all',role:'report',estateIds:['est-01','est-02'],divisionIds:['div-01','div-02','div-03','div-04']},
  {id:'trial-east',role:'report',estateIds:['est-01'],divisionIds:['div-01','div-02']},
  {id:'trial-viewer',role:'view',estateIds:['est-01'],divisionIds:['div-01']},
  {id:'trial-empty',role:'report',estateIds:[],divisionIds:[]},
] as const;
const hash=(input:string)=>createHash('sha256').update(input).digest();
const unavailable=()=>new ReportError(503,'EXPORT_UNAVAILABLE','Synthetic exports are unavailable.');
const forbidden=()=>new ReportError(403,'FORBIDDEN','Export permission or scope is unavailable.');
export function trialPort(raw:string|undefined):number {
  const port=Number(raw);
  if (!raw || !/^\d{4,5}$/.test(raw) || port<1024 || port>65535 || [3000,3100,5184,5432].includes(port)) throw unavailable();
  return port;
}
function secret(file:string|undefined):string {
  try {
    if (file) {
      const value=readFileSync(file,'utf8').trim();
      if (/^[a-f0-9]{64}$/.test(value)) return value;
    }
  } catch { throw unavailable(); }
  throw unavailable();
}

export class ExportMode {
  constructor(private readonly env=process.env) {}
  get enabled(){return this.env.ANALYTICS_EXPORT_TRIAL==='true' || this.env.ANALYTICS_EXPORT_LOCAL==='true';}
  private jwtKey?: Buffer;
  private actors: Buffer[]=[];
  writerConfig?: pg.ClientConfig;
  private versionPolicy?: PostgresVersionPolicy;

  acceptsWriterVersion(version: unknown): boolean {
    return this.versionPolicy !== undefined && acceptsPostgresVersion(this.versionPolicy, version);
  }

  async onModuleInit() {
    if (!this.enabled) return;
    const policy = postgresVersionPolicy(this.env);
    assertIsolatedPostgresRuntime(policy, this.env);
    const target=reportingTarget(this.env);
    if (!target && (!['test','development'].includes(this.env.NODE_ENV??'') || this.env.ANALYTICS_DATA_SOURCE!=='postgres' ||
      this.env.ANALYTICS_DB_ENABLED!=='true' || this.env.ANALYTICS_DB_NAME!=='tealeaf_p5_clone' ||
      this.env.ANALYTICS_DB_USER!=='tealeaf_p5_reader')) throw unavailable();
    const port=target?.port ?? trialPort(this.env.ANALYTICS_DB_PORT);
    if (!target && port===trialPort(this.env.PORT)) throw unavailable();
    const tokenSecrets=actorTable.map(a=>secret(this.env['EXPORT_TOKEN_'+a.id.replaceAll('-','_').toUpperCase()+'_FILE']));
    const key=secret(this.env.EXPORT_VIEW_KEY_FILE);
    const writerPassword=secret(this.env.EXPORT_WRITER_PASSWORD_FILE);
    if (new Set([...tokenSecrets,key,writerPassword,secret(this.env.ANALYTICS_DB_PASSWORD_FILE)]).size!==7) throw unavailable();
    this.actors=tokenSecrets.map(hash);
    this.jwtKey=Buffer.from(key,'hex');
    const clientConfig={host:'127.0.0.1',port,database:target?.database ?? 'tealeaf_p5_clone',user:target?.writer ?? 'tealeaf_export_trial_writer',
      password:writerPassword,connectionTimeoutMillis:1000,statement_timeout:1500};
    const client=new pg.Client(clientConfig);
    client.on('error',()=>{});
    try{
      await client.connect();
      const result=await client.query(
        "SELECT current_database() db, current_user role, current_setting('server_version_num') version, shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()),'pg_database') marker, (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls OR EXISTS(SELECT FROM pg_auth_members WHERE member=r.oid)) elevated FROM pg_roles r WHERE rolname=current_user");
      const state=result.rows[0];
      const validMarker = target
        ? (await client.query('SELECT '+reportingAuditMarkerSql+' marker')).rows[0]?.marker===reportingAuditMarker
        : state?.marker===trialMarker;
      if (!validMarker || state?.db!==clientConfig.database || state.role!==clientConfig.user || !acceptsPostgresVersion(policy, state.version) || state.elevated!==false) throw unavailable();
    } catch {throw unavailable();}
    finally {await client.end().catch(()=>undefined);}
    this.versionPolicy = policy;
    this.writerConfig=clientConfig;
  }

  actor(header: string|undefined): TrialActor {
    if (!this.enabled || !this.writerConfig) throw unavailable();
    if (!header || !/^Bearer [a-f0-9]{64}$/.test(header))
      throw new ReportError(401,'AUTHENTICATION_REQUIRED','A synthetic trial session is required.');
    const digest=hash(header.slice(7));
    const index=this.actors.findIndex(candidate=>timingSafeEqual(candidate,digest));
    if(index<0)throw new ReportError(401,'AUTHENTICATION_REQUIRED','A synthetic trial session is required.');
    const actor=actorTable[index];
    if(actor.role!=='report' || !actor.estateIds.length || !actor.divisionIds.length)throw forbidden();
    return {id:actor.id,scope:{kind:'authorized',estateIds:actor.estateIds,divisionIds:actor.divisionIds}};
  }

  issue(binding:string) {
    if (!this.jwtKey) throw unavailable();
    return issueEstateProof(this.jwtKey,binding);
  }

  validate(token:string,binding:string) {
    validateEstateProof(this.jwtKey,token,binding);
  }
}
