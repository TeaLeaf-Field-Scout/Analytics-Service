import { randomUUID } from 'node:crypto';
import { Body, Controller, Headers, Inject, Post, Req, Res, UseFilters } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ExactEstateExportService } from '../application/exact-estate-export.service.js';
import { ReportError } from '../application/report-query.js';
import { resolveAllowedOrigins } from './correlation-id.middleware.js';
import { ReportErrorFilter } from './report-error.filter.js';

@Controller('api/v1/analytics/estates')
@UseFilters(ReportErrorFilter)
export class ExactEstateExportController {
  constructor(@Inject(ExactEstateExportService) private readonly service: ExactEstateExportService) {}

  @Post('export')
  async export(@Headers('authorization') credential: string | undefined, @Body() body: unknown,
    @Req() request: Request, @Res() response: Response) {
    const requested = request.get('x-correlation-id');
    const correlationId = requested && /^[A-Za-z0-9_-]{1,128}$/.test(requested) ? requested : randomUUID();
    response.set('x-correlation-id', correlationId);
    response.set('X-Content-Type-Options', 'nosniff');
    const origin = request.get('origin');
    const configuredOrigins = resolveAllowedOrigins(process.env);
    const allowedOrigins = configuredOrigins.length > 0 ? configuredOrigins : ['http://127.0.0.1:5186'];
    if (origin !== undefined && !allowedOrigins.includes(origin)) {
      throw new ReportError(403, 'FORBIDDEN', 'The export origin is unavailable.');
    }
    if (!request.is('application/json') || request.originalUrl.includes('?')) {
      throw new ReportError(400, 'VALIDATION_ERROR', 'Invalid export request.');
    }
    const cancelled = () => request.aborted || response.destroyed;
    try {
      const result = await this.service.export(body, credential, cancelled, correlationId);
      if (!result || cancelled()) return;
      const format = result.headers['Content-Type'] === 'application/pdf' ? 'pdf' : 'xlsx';
      response.status(200).set({ ...result.headers, 'X-Analytics-Mode': 'protected-synthetic-estate-' + format });
      response.end(result.bytes);
    } catch (error) {
      if (cancelled()) return;
      if (response.headersSent) { response.destroy(); return; }
      throw error;
    }
  }
}
