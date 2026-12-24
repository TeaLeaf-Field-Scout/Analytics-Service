import { Controller, Get, Header, Headers, Inject, Query, UseFilters } from '@nestjs/common';
import { ExactDivisionReportService } from '../application/exact-division-report.service.js';
import { ReportErrorFilter } from './report-error.filter.js';

@Controller('api/v1/analytics')
@UseFilters(ReportErrorFilter)
export class ExactDivisionReportController {
  constructor(@Inject(ExactDivisionReportService) private readonly reports: ExactDivisionReportService) {}

  @Get('divisions')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Analytics-Mode', 'protected-synthetic-divisions')
  read(@Query() query: Record<string, unknown>, @Headers('authorization') authorization?: string) {
    return this.reports.read(query, authorization);
  }
}
