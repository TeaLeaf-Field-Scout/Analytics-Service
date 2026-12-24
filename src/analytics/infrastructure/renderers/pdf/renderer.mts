import { createHash } from 'node:crypto';
import { PDFDocument, StandardFonts } from '@pdfme/pdf-lib';
import type { Artifact, EstateDataset, Metrics, PdfRenderer, RenderFailure } from './contracts.mjs';
import { drawReport } from './layout.mjs';

export const limits = Object.freeze({rows:200, pages:32, bytes:2*1024*1024, concurrency:2});
const messages={INVALID_DATASET:'Invalid synthetic Estate Overview dataset.',
  LIMIT_EXCEEDED:'PDF trial resource limit exceeded.',RENDER_FAILED:'PDF could not be rendered.'};
export class TrialError extends Error {
  constructor(readonly code: RenderFailure){super(messages[code]);}
}
const invalid=(): never=>{throw new TrialError('INVALID_DATASET');};
const token=(v:unknown):v is string=>typeof v==='string' && /^[A-Za-z0-9_-]{1,40}$/.test(v);
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&v.length>0&&v.length<=max&&
  /^[\x20-\x7E\u00A1-\u00AC\u00AE-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D]*$/u.test(v);
const instant=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(v)&&
  Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===(v.includes('.') ? v : v.slice(0,-1)+'.000Z');
function validateMetrics(m:Metrics){
  const values=[m?.totalObservations,m?.verified,m?.awaitingReview,m?.flagged,m?.confirmedDiagnoses,
    m?.countsByStatus?.correction_requested,m?.countsByStatus?.referred];
  if(!values.every(n=>Number.isInteger(n)&&n>=0&&n<=1e9)||
     !Number.isFinite(m?.verificationRatePercent)||m.verificationRatePercent<0||m.verificationRatePercent>100)invalid();
}
function validate(dataset:EstateDataset){
  if(!dataset||!Array.isArray(dataset.rows))invalid();
  const {meta,rows,totals}=dataset;
  if(rows.length>limits.rows)throw new TrialError('LIMIT_EXCEEDED');
  if(meta?.classification!=='synthetic'||meta.timezone!=='Asia/Colombo'||
    !instant(meta.generatedAt)||!instant(meta.asOf)||Date.parse(meta.asOf)>Date.parse(meta.generatedAt)||
    (meta.freshnessAt!==null&&(!instant(meta.freshnessAt)||Date.parse(meta.freshnessAt)>Date.parse(meta.generatedAt)))||
    !(token(meta.snapshotId) || (meta.authorizedDivisionsOnly === true && /^estate-[A-Za-z0-9_-]{43}$/.test(meta.snapshotId)))||!text(meta.filters,540)||!Array.isArray(meta.estateIds)||!Array.isArray(meta.divisionIds)||
    ![...meta.estateIds,...meta.divisionIds].every(token)||
    meta.estateIds.join(', ').length+meta.divisionIds.join(', ').length>420)invalid();
  validateMetrics(totals);
  const seen=new Set<string>();
  for(const row of rows){
    if(!token(row?.id)||!text(row.name,170)||!meta.estateIds.includes(row.id)||seen.has(row.id))invalid();
    seen.add(row.id);
    validateMetrics(row);
  }
}
interface TestOptions {
  loadFont?: (doc: PDFDocument, font: StandardFonts) => ReturnType<PDFDocument['embedFont']>;
  serialize?: (doc: PDFDocument) => Promise<Uint8Array>;
  maxBytes?: number;
  maxPages?: number;
}
export class AlternativePdfRenderer implements PdfRenderer {
  #active=0;
  constructor(private readonly options:TestOptions={}) {}
  async render(dataset:EstateDataset):Promise<Artifact> {
    validate(dataset);
    if(this.#active>=limits.concurrency)throw new TrialError('LIMIT_EXCEEDED');
    this.#active++;
    try {
      const doc=await PDFDocument.create();
      doc.setTitle('Synthetic Estate Overview Report');
      doc.setAuthor('TeaLeaf Field Scout');
      doc.setCreationDate(new Date(dataset.meta.generatedAt));
      doc.setModificationDate(new Date(dataset.meta.generatedAt));
      const load=this.options.loadFont??((document,font)=>document.embedFont(font));
      const body=await load(doc,StandardFonts.Helvetica);
      const bold=await load(doc,StandardFonts.HelveticaBold);
      const pageCount=drawReport(doc,dataset,{body,bold},()=>{
        if(doc.getPageCount()>=Math.min(limits.pages,this.options.maxPages??limits.pages))throw new TrialError('LIMIT_EXCEEDED');
      });
      const bytes=await (this.options.serialize??(document=>document.save()))(doc);
      if(bytes.byteLength>Math.min(limits.bytes,this.options.maxBytes??limits.bytes))throw new TrialError('LIMIT_EXCEEDED');
      const buffer=Buffer.from(bytes);
      return {buffer,format:'pdf',bytes:buffer.byteLength,sha256:createHash('sha256').update(buffer).digest('hex'),
        rowCount:dataset.rows.length,pageCount,generatedAt:dataset.meta.generatedAt,snapshotId:dataset.meta.snapshotId};
    }catch(error){
      throw error instanceof TrialError?error:new TrialError('RENDER_FAILED');
    }finally{
      this.#active--;
    }
  }
}
