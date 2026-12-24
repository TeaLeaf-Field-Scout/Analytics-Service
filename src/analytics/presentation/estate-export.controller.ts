import { randomUUID } from 'node:crypto';
import { Body, Controller, Headers, HttpCode, Post, Req, Res, UseFilters } from '@nestjs/common';
import type { Request, Response } from 'express';
import { EstateExportService } from '../application/estate-export.js';
import { ExportMode } from '../infrastructure/export-mode.js';
import { ReportErrorFilter } from './report-error.filter.js';

@Controller('api/v1/analytics/estates')
@UseFilters(ReportErrorFilter)
export class EstateExportController {
  constructor(private readonly service: EstateExportService, private readonly mode: ExportMode) {}

  @Post('export')
  @HttpCode(200)
  async export(@Headers('authorization') authorization: string | undefined, @Body() body:unknown,
    @Req() request:Request, @Res() response:Response) {
    const actor=this.mode.actor(authorization);
    const requested=request.get('x-correlation-id');
    const id=requested && /^[a-zA-Z0-9_-]{1,128}$/.test(requested)?requested:randomUUID();
    response.setHeader('x-correlation-id',id);
    const cancelled=()=>request.aborted || response.destroyed;
    try {
      const result=await this.service.export(actor,body,id,cancelled);
      if (!result||cancelled()) return;
      const {format,artifact,generatedAt}=result;
      const date=generatedAt.slice(0,10).replaceAll('-','');
      response.status(200).set({
        'Content-Type':format==='pdf'?'application/pdf':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition':'attachment; filename="estate-overview-'+date+'.'+format+'"',
        'Content-Length':String(artifact.bytes),
        'Cache-Control':'private, no-store',
        'X-Content-Type-Options':'nosniff',
      });
      response.end(artifact.buffer);
    } catch(error){
      if(cancelled())return;
      if(response.headersSent){ response.destroy(); return; }
      throw error;
    }
  }
}

