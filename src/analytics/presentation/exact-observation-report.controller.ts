import { Controller, Get, Header, Headers, Inject, Query, UseFilters } from '@nestjs/common';
import { ExactObservationReportService } from '../application/exact-observation-report.service.js';
import { ReportErrorFilter } from './report-error.filter.js';

@Controller('api/v1/analytics')
@UseFilters(ReportErrorFilter)
export class ExactObservationReportController {
  constructor(@Inject(ExactObservationReportService) private readonly reports: ExactObservationReportService) {}

  @Get('observations')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Analytics-Mode', 'protected-synthetic-observations')
  read(@Query() query: Record<string, unknown>, @Headers('authorization') authorization?: string) {
    return this.reports.read(query, authorization);
  }
}
