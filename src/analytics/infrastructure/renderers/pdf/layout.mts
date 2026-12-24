const displayRate=(rate:number)=>String(Number(rate.toFixed(2)))+'%';
import { rgb, type PDFDocument, type PDFFont, type PDFPage } from '@pdfme/pdf-lib';
import type { EstateDataset, Metrics } from './contracts.mjs';
export const notice='SYNTHETIC DEVELOPMENT REPORT — NOT FOR OPERATIONAL USE';
const paper:[number,number]=[841.89,595.28];
const left=45, bottom=529;
const widths=[185,82,63,79,58,76,60,74,74];
const tableWidth=widths.reduce((sum,w)=>sum+w,0);
const labels=['Estate','Observations','Verified','Awaiting review','Flagged','Correction req.','Referred','Confirmed dx','Verification'];
const ink=rgb(.122,.161,.216), forest=rgb(.106,.369,.125), green=rgb(.18,.49,.196), pale=rgb(.91,.961,.914), lineColor=rgb(.898,.906,.922);
const zone=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Colombo',dateStyle:'medium',timeStyle:'medium'});
const time=(v:string)=>zone.format(new Date(v))+' (Asia/Colombo)';
const metrics=(row:Metrics)=>[row.totalObservations,row.verified,row.awaitingReview,row.flagged,
  row.countsByStatus.correction_requested,row.countsByStatus.referred,row.confirmedDiagnoses,
  displayRate(row.verificationRatePercent)].map(String);
function wrap(text:string,font:PDFFont,size:number,width:number):string[]{
  const lines:string[]=[];
  let current='';
  const fits=(v:string)=>font.widthOfTextAtSize(v,size)<=width;
  for(const word of text.split(' ')){
    const combined=current?current+' '+word:word;
    if(fits(combined)){current=combined;continue;}
    if(current){lines.push(current);current='';}
    if(fits(word)){current=word;continue;}
    for(const c of word){
      if(!fits(current+c)){lines.push(current);current='';}
      current+=c;
    }
  }
  if(current||!lines.length)lines.push(current);
  return lines;
}
export function drawReport(doc:PDFDocument,{meta,rows,totals}:EstateDataset,
  fonts:{body:PDFFont;bold:PDFFont},checkPage:()=>void):number {
  let page:PDFPage, y=0;
  const draw=(value:string,x:number,top:number,size:number,font:PDFFont,color=ink)=>
    page.drawText(value,{x,y:paper[1]-top-size,size,font,color});
  const band=(top:number,height:number,color:typeof ink)=>
    page.drawRectangle({x:left,y:paper[1]-top-height,width:tableWidth,height,color});
  const rule=(top:number)=>page.drawLine({start:{x:left,y:paper[1]-top},end:{x:left+tableWidth,y:paper[1]-top},thickness:.5,color:lineColor});
  function paragraph(value:string,size=10,bold=false,color=ink){
    const font=bold?fonts.bold:fonts.body;
    const lines=wrap(value,font,size,tableWidth);
    for(const line of lines){draw(line,left,y,size,font,color);y+=size+3;}
    y+=6;
  }
  function table(values:string[], style:'normal'|'header'|'total'='normal'){
    const bold=style!=='normal',font=bold?fonts.bold:fonts.body,size=10,step=12;
    const rendered=values.map((value,i)=>wrap(value,font,size,widths[i]-12));
    const height=Math.max(...rendered.map(lines=>lines.length))*step+14;
    if(style!=='header'&&y+height>bottom)start(false);
    if(y+height>bottom)throw new Error('Layout exceeded printable bounds');
    if(bold)band(y,height,pale);
    let x=left;
    rendered.forEach((lines,i)=>{
      lines.forEach((line,j)=>draw(line,x+(i===0?6:widths[i]-6-font.widthOfTextAtSize(line,size)),y+6+j*step,size,font));
      x+=widths[i];
    });
    y+=height;
    rule(y);
  }
  function start(first:boolean){
    checkPage();
    page=doc.addPage(paper);y=40;
    band(y,3,green);y+=13;
    paragraph('TeaLeaf Field Scout | Estate Manager & Analytics',11,true,forest);
    paragraph(first?'Estate Overview Report':'Estate Overview Report — continued',first?24:17,true,forest);
    paragraph(notice,10,true,forest);
    if(first){
      paragraph('Generated: '+time(meta.generatedAt));
      paragraph('Source freshness: '+(meta.freshnessAt===null?'Unavailable':time(meta.freshnessAt)));
      paragraph('Report cutoff: '+time(meta.asOf)+' | Snapshot: '+meta.snapshotId);
      paragraph('Applied filters: '+meta.filters);
      paragraph('Synthetic scope: '+meta.estateIds.join(', ')+(meta.divisionIds.length?' | Divisions: '+meta.divisionIds.join(', '):''));
      paragraph('Observations '+totals.totalObservations+'   |   Verified '+totals.verified+'   |   Awaiting review '+totals.awaitingReview+
        '   |   Confirmed diagnoses '+totals.confirmedDiagnoses+'   |   Verification '+displayRate(totals.verificationRatePercent),11,true);
      paragraph('Trial uses the prepared reporting cohort. Confirmed diagnoses and observation review counts are separate.');
    }
    table(labels,'header');
  }
  start(true);
  if(!rows.length){y+=10;paragraph('No matching estates for the applied filters.',11,true);}
  for(const row of rows)table([row.name+' ('+row.id+')',...metrics(row)]);
  table([meta.authorizedDivisionsOnly ? 'Authorized Division totals' : 'Overall total',...metrics(totals)],'total');
  const pages=doc.getPages();
  pages.forEach((p,i)=>{
    page=p;
    rule(544);
    const footer='Synthetic reporting trial | Page '+(i+1)+' of '+pages.length;
    draw(footer,left+tableWidth-fonts.body.widthOfTextAtSize(footer,9),552,9,fonts.body);
  });
  return pages.length;
}
