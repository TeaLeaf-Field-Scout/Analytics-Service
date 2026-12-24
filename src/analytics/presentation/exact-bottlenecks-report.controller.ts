import { Controller, Get, Header, Headers, Inject, Query, UseFilters } from '@nestjs/common';
import { ExactBottlenecksReportService } from '../application/exact-bottlenecks-report.service.js';
import { ReportErrorFilter } from './report-error.filter.js';

@Controller('api/v1/analytics')
@UseFilters(ReportErrorFilter)
export class ExactBottlenecksReportController {
  constructor(@Inject(ExactBottlenecksReportService) private readonly reports: ExactBottlenecksReportService) {}

  @Get('bottlenecks')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Analytics-Mode', 'protected-synthetic-bottlenecks')
  read(@Query() query: Record<string, unknown>, @Headers('authorization') authorization?: string) {
    return this.reports.read(query, authorization);
  }
}
