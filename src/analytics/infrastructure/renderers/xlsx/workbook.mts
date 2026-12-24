import { utils, type CellObject, type WorkBook } from 'xlsx';
import type { EstateDataset, Metrics } from './contracts.mjs';
export const notice='SYNTHETIC DEVELOPMENT REPORT — NOT FOR OPERATIONAL USE';
const limitation='Trial uses the prepared reporting cohort. Confirmed diagnoses and observation review counts are separate.';
const title='Estate Overview Report';
const headings=['Estate ID','Estate name','Observations','Verified','Awaiting review','Flagged','Correction requested','Referred','Confirmed diagnoses','Verification rate'];
const literal=(value:string):CellObject=>({t:'s',v:value});
const count=(value:number):CellObject=>({t:'n',v:value});
const rate=(value:number):CellObject=>({t:'n',v:value/100,z:'0.00%'});
const text=(...values:string[])=>values.map(literal);
const measures=(row:Metrics)=>[row.totalObservations,row.verified,row.awaitingReview,row.flagged,
  row.countsByStatus.correction_requested,row.countsByStatus.referred,row.confirmedDiagnoses].map(count).concat(rate(row.verificationRatePercent));
export function makeWorkbook({meta,rows,totals}:EstateDataset):WorkBook {
  const book=utils.book_new();
  function append(name:string, cells:CellObject[][],widths:number[]){
    const sheet=utils.aoa_to_sheet(cells);
    sheet['!cols']=widths.map(wch=>({wch}));
    utils.book_append_sheet(book,sheet,name);
  }
  append('Summary',[
    text(notice),text('TeaLeaf Field Scout'),text('Estate Manager & Analytics'),text(title),
    text('Generated',meta.generatedAt),text('Timezone',meta.timezone),
    text(meta.authorizedDivisionsOnly ? 'Authorized Division totals' : 'Metric','Value'),
    ...headings.slice(2).map((name,i)=>[literal(name),measures(totals)[i]]),
    text('Limitations',limitation),
  ],[67,32]);
  const table=[text(notice),text(...headings),...rows.map(row=>[...text(row.id,row.name),...measures(row)])];
  if(!rows.length)table.push(text('No matching estates for the applied filters.'));
  table.push([...text('',meta.authorizedDivisionsOnly ? 'Authorized Division totals' : 'Overall total'),...measures(totals)]);
  const estateNameWidth=rows.reduce((width,row)=>Math.max(width,Array.from(row.name).length+12),48);
  append('Estate Overview',table,[66,estateNameWidth,15,12,17,12,24,12,23,20]);
  append('Filters and metadata',[
    text(notice),text('Report identifier','AN-02'),text('Report title',title),
    text('Classification',meta.classification),text('Applied filters',meta.filters),
    text('Estate scope',meta.estateIds.join(', ')||'None'),text('Division scope',meta.divisionIds.join(', ')||'None'),
    text('Snapshot version',meta.snapshotId),text('Report cutoff',meta.asOf),text('Generated',meta.generatedAt),
    text('Source freshness',meta.freshnessAt??'Unavailable'),text('Timezone',meta.timezone),text('Limitations',limitation),
  ],[67,85]);
  return book;
}
