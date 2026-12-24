import { Controller, Get, Header, Inject, UseFilters } from '@nestjs/common';
import {
  ANALYTICS_LOCAL_SCOPE,
  type AnalyticsScope,
} from '../application/analytics.repository.js';
import { ReportErrorFilter } from './report-error.filter.js';
import { AnalyticsService } from '../application/analytics.service.js';
import type { DashboardResponseDto } from '../application/dashboard-response.dto.js';

@Controller('analytics')
@UseFilters(ReportErrorFilter)
export class AnalyticsController {
  constructor(
    private readonly analyticsService: AnalyticsService,
    @Inject(ANALYTICS_LOCAL_SCOPE) private readonly localScope: AnalyticsScope,
  ) {}

  @Get('dashboard')
  @Header('Cache-Control', 'private, no-store')
  getDashboard(): Promise<DashboardResponseDto> {
    return this.analyticsService.getDashboard({
      scope: this.localScope,
    });
  }
}
