import { createHash } from 'node:crypto';
import { writeXLSX, type WorkBook } from 'xlsx';
import type { EstateDataset, XlsxArtifact, XlsxRenderer } from './xlsx-port.mjs';
import { limits, TrialError, validate } from './validation.mjs';
import { makeWorkbook } from './workbook.mjs';

function serialize(book:WorkBook):Buffer {
  const raw:unknown=writeXLSX(book,{type:'buffer',compression:false,bookSST:true,cellStyles:true,bookVBA:false});
  if(!Buffer.isBuffer(raw))throw new TrialError('RENDER_FAILED');
  return raw;
}
interface TrialOptions {
  serialize?: (book:WorkBook)=>Buffer;
  maxBytes?: number;
}
export class SheetJsRenderer implements XlsxRenderer {
  #active=0;
  constructor(private readonly options:TrialOptions={}){}
  async render(dataset:EstateDataset):Promise<XlsxArtifact>{
    validate(dataset);
    if(this.#active>=limits.concurrent)throw new TrialError('LIMIT_EXCEEDED');
    this.#active++;
    try{
      // Hold an admission slot during queued work. Serialization is synchronous.
      await Promise.resolve();
      const book=makeWorkbook(dataset);
      const buffer=(this.options.serialize??serialize)(book);
      if(buffer.byteLength>Math.min(this.options.maxBytes??limits.finalBytes,limits.finalBytes))throw new TrialError('LIMIT_EXCEEDED');
      return {buffer,format:'xlsx',bytes:buffer.byteLength,sha256:createHash('sha256').update(buffer).digest('hex'),
        worksheetCount:book.SheetNames.length,rowCount:dataset.rows.length,
        generatedAt:dataset.meta.generatedAt,snapshotId:dataset.meta.snapshotId};
    }catch(error){
      throw error instanceof TrialError?error:new TrialError('RENDER_FAILED');
    }finally{
      this.#active--;
    }
  }
}
