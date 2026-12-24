import { Controller, Get, Header, Headers, Inject, Query, UseFilters } from '@nestjs/common';
import { ExactDashboardService } from '../application/exact-dashboard.service.js';
import { ReportErrorFilter } from './report-error.filter.js';

@Controller('api/v1/analytics')
@UseFilters(ReportErrorFilter)
export class ExactDashboardController {
  constructor(@Inject(ExactDashboardService) private readonly dashboardService: ExactDashboardService) {}

  @Get('dashboard')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Analytics-Mode', 'protected-synthetic-dashboard')
  dashboard(@Query() query: Record<string, unknown>, @Headers('authorization') authorization?: string) {
    return this.dashboardService.read(query, authorization);
  }
}
