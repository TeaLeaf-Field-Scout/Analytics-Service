import { Controller, Get, Header, Headers, Inject, Query, UseFilters } from '@nestjs/common';
import { ExactComparisonReportService } from '../application/exact-comparison-report.service.js';
import { ReportErrorFilter } from './report-error.filter.js';

@Controller('api/v1/analytics')
@UseFilters(ReportErrorFilter)
export class ExactComparisonReportController {
  constructor(@Inject(ExactComparisonReportService) private readonly reports: ExactComparisonReportService) {}

  @Get('suspected-vs-confirmed')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Analytics-Mode', 'protected-synthetic-suspected-vs-confirmed')
  read(@Query() query: Record<string, unknown>, @Headers('authorization') authorization?: string) {
    return this.reports.read(query, authorization);
  }
}
