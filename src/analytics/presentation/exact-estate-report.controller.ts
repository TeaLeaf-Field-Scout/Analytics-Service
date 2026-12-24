import { Controller, Get, Header, Headers, Inject, Query, UseFilters } from '@nestjs/common';
import { ExactEstateReportService } from '../application/exact-estate-report.service.js';
import { ReportErrorFilter } from './report-error.filter.js';

@Controller('api/v1/analytics')
@UseFilters(ReportErrorFilter)
export class ExactEstateReportController {
  constructor(@Inject(ExactEstateReportService) private readonly reports: ExactEstateReportService) {}

  @Get('estates')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Analytics-Mode', 'protected-synthetic-estates')
  read(@Query() query: Record<string, unknown>, @Headers('authorization') authorization?: string) {
    return this.reports.read(query, authorization);
  }
}
