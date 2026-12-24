import type { EstateDataset, Metrics, RenderFailure } from './contracts.mjs';

export const limits=Object.freeze({
  rows:200, sheets:3, cells:2200, name:200, filter:1024, scope:1600,
  textBytes:32*1024, estimatedBytes:512*1024, finalBytes:512*1024, concurrent:2,
});
const messages={
 INVALID_DATASET:'Invalid synthetic Estate Overview dataset.',
 LIMIT_EXCEEDED:'XLSX trial resource limit exceeded.',
 RENDER_FAILED:'XLSX could not be rendered.',
};
export class TrialError extends Error {
  constructor(readonly code:RenderFailure){super(messages[code]);}
}
const invalid=():never=>{throw new TrialError('INVALID_DATASET');};
const exceeded=():never=>{throw new TrialError('LIMIT_EXCEEDED');};
const token=(value:unknown)=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,40}$/.test(value);
const instant=(value:unknown)=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===(value.includes('.') ? value : value.slice(0,-1)+'.000Z');
function text(value:string,limit:number){
  // oxlint-disable-next-line eslint/no-control-regex -- Intentional XML 1.0 control-character rejection.
  if(typeof value!=='string'||!value.length||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u.test(value)||
    /_x[0-9a-f]{4}_/i.test(value))invalid();
  if(value.length>limit)exceeded();
}
function metrics(row:Metrics){
  const counts=[row?.totalObservations,row?.verified,row?.awaitingReview,row?.flagged,
    row?.countsByStatus?.correction_requested,row?.countsByStatus?.referred,row?.confirmedDiagnoses];
  // Excel preserves up to 15 significant decimal digits.
  if(!counts.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=999_999_999_999_999)||
    !Number.isFinite(row?.verificationRatePercent)||row.verificationRatePercent<0||row.verificationRatePercent>100)invalid();
}
export function validate(dataset:EstateDataset){
  if(!dataset||!Array.isArray(dataset.rows))invalid();
  const {meta,rows,totals}=dataset;
  if(rows.length>limits.rows)exceeded();
  if(meta?.classification!=='synthetic'||meta.timezone!=='Asia/Colombo'||
    !(token(meta.snapshotId) || (meta.authorizedDivisionsOnly === true && /^estate-[A-Za-z0-9_-]{43}$/.test(meta.snapshotId)))||
    !instant(meta.asOf)||!instant(meta.generatedAt)||Date.parse(meta.asOf)>Date.parse(meta.generatedAt)||
    (meta.freshnessAt!==null&&(!instant(meta.freshnessAt)||Date.parse(meta.freshnessAt)>Date.parse(meta.generatedAt)))||
    !Array.isArray(meta.estateIds)||!Array.isArray(meta.divisionIds))invalid();
  if(meta.estateIds.length>limits.rows||meta.divisionIds.length>limits.rows)exceeded();
  if(![...meta.estateIds,...meta.divisionIds].every(token)||
    new Set(meta.estateIds).size!==meta.estateIds.length||new Set(meta.divisionIds).size!==meta.divisionIds.length)invalid();
  const scope=meta.estateIds.join(', ')+meta.divisionIds.join(', ');
  if(scope.length>limits.scope)exceeded();
  text(meta.filters,limits.filter);
  let textBytes=Buffer.byteLength(meta.filters)+Buffer.byteLength(scope);
  metrics(totals);
  const seen=new Set<string>(), allowed=new Set(meta.estateIds);
  for(const row of rows){
    if(!token(row?.id)||!allowed.has(row.id)||seen.has(row.id))invalid();
    text(row.name,limits.name);
    metrics(row);
    textBytes+=Buffer.byteLength(row.name)+Buffer.byteLength(row.id);
    seen.add(row.id);
  }
  const estimatedCells=rows.length*10+100;
  const estimate=64*1024+estimatedCells*96+textBytes*6;
  if(estimatedCells>limits.cells||textBytes>limits.textBytes||estimate>limits.estimatedBytes)exceeded();
}
