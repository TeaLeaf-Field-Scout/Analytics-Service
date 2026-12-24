import {
  Controller,
  Get,
  Headers,
  Header,
  Inject,
  Query,
  UseFilters,
} from '@nestjs/common';
import { AnalyticsReportsService } from '../application/analytics-reports.service.js';
import {
  ANALYTICS_LOCAL_SCOPE,
  type AnalyticsScope,
} from '../application/analytics.repository.js';
import { EstateExportService } from '../application/estate-export.js';
import { ExportMode } from '../infrastructure/export-mode.js';
import { ReportErrorFilter } from './report-error.filter.js';

@Controller()
@UseFilters(ReportErrorFilter)
export class AnalyticsReportsController {
  constructor(
    private readonly reports: AnalyticsReportsService,
    @Inject(ANALYTICS_LOCAL_SCOPE) private readonly localScope: AnalyticsScope,
    private readonly exportService: EstateExportService,
    private readonly exportMode: ExportMode,
  ) {}

  @Get('api/v1/analytics/dashboard')
  @Header('Cache-Control', 'private, no-store')
  dashboard(@Query() query: Record<string, unknown>) {
    return this.reports.read('dashboard', query, this.localScope);
  }

  @Get(['api/v1/analytics/estates', 'analytics/estates'])
  @Header('Cache-Control', 'private, no-store')
  estates(@Query() query: Record<string, unknown>, @Headers('authorization') authorization?: string) {
    if (this.exportMode.enabled && authorization)
      return this.exportService.view(this.exportMode.actor(authorization), query);
    return this.reports.read('estates', query, this.localScope);
  }

  @Get(['api/v1/analytics/divisions', 'analytics/divisions'])
  @Header('Cache-Control', 'private, no-store')
  divisions(@Query() query: Record<string, unknown>) {
    return this.reports.read('divisions', query, this.localScope);
  }

  @Get(['api/v1/analytics/observations', 'analytics/observations'])
  @Header('Cache-Control', 'private, no-store')
  observations(@Query() query: Record<string, unknown>) {
    return this.reports.read('observations', query, this.localScope);
  }

  @Get(['api/v1/analytics/diseases', 'analytics/diseases'])
  @Header('Cache-Control', 'private, no-store')
  diseases(@Query() query: Record<string, unknown>) {
    return this.reports.read('diseases', query, this.localScope);
  }

  @Get([
    'api/v1/analytics/suspected-vs-confirmed',
    'analytics/suspected-vs-confirmed',
  ])
  @Header('Cache-Control', 'private, no-store')
  suspectedVsConfirmed(@Query() query: Record<string, unknown>) {
    return this.reports.read('suspected-vs-confirmed', query, this.localScope);
  }

  @Get(['api/v1/analytics/bottlenecks', 'analytics/bottlenecks'])
  @Header('Cache-Control', 'private, no-store')
  bottlenecks(@Query() query: Record<string, unknown>) {
    return this.reports.read('bottlenecks', query, this.localScope);
  }

  @Get(['api/v1/analytics/filters', 'analytics/filters'])
  @Header('Cache-Control', 'private, no-store')
  filters(@Query() query: Record<string, unknown>) {
    return this.reports.read('filters', query, this.localScope);
  }

  @Get(['api/v1/analytics/freshness', 'analytics/freshness'])
  @Header('Cache-Control', 'private, no-store')
  freshness(@Query() query: Record<string, unknown>) {
    return this.reports.read('freshness', query, this.localScope);
  }
}
