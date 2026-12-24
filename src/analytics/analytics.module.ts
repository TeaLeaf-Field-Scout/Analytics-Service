import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import {
  DRIZZLE_CONNECTION,
  type DrizzleConnection,
} from '../database/drizzle.connection.js';
import {
  ANALYTICS_LOCAL_SCOPE,
  ANALYTICS_REPOSITORY,
} from './application/analytics.repository.js';
import type { AnalyticsRepository } from './application/analytics.repository.js';
import { AnalyticsService } from './application/analytics.service.js';
import { AnalyticsReportsService } from './application/analytics-reports.service.js';
import { FixtureAnalyticsRepository } from './infrastructure/fixture-analytics.repository.js';
import { DrizzleAnalyticsRepository } from './infrastructure/drizzle-analytics.repository.js';
import { analyticsMode, localScope } from './infrastructure/analytics-mode.js';
import { AnalyticsController } from './presentation/analytics.controller.js';
import { AnalyticsReportsController } from './presentation/analytics-reports.controller.js';

import { ExportMode } from './infrastructure/export-mode.js';
import { ExportAdapters } from './infrastructure/export-adapters.js';
import { EstateExportService } from './application/estate-export.js';
import { EstateExportController } from './presentation/estate-export.controller.js';

const ANALYTICS_MODE = Symbol('ANALYTICS_MODE');

@Module({
  imports: [DatabaseModule],
  controllers: [AnalyticsController, AnalyticsReportsController, EstateExportController],
  providers: [
    { provide: ExportMode, useFactory: () => new ExportMode() },
    {
      provide: EstateExportService,
      inject: [ANALYTICS_REPOSITORY, ExportMode],
      useFactory: (repository: AnalyticsRepository, mode: ExportMode) =>
        new EstateExportService(repository, new ExportAdapters(mode)),
    },
    { provide: ANALYTICS_MODE, useFactory: () => analyticsMode(process.env) },
    {
      provide: ANALYTICS_LOCAL_SCOPE,
      inject: [ANALYTICS_MODE],
      useFactory: localScope,
    },
    {
      provide: ANALYTICS_REPOSITORY,
      inject: [ANALYTICS_MODE, DRIZZLE_CONNECTION],
      useFactory: (
        mode: ReturnType<typeof analyticsMode>,
        drizzle: DrizzleConnection,
      ): AnalyticsRepository => {
        if (mode === 'fixture') return new FixtureAnalyticsRepository();
        return new DrizzleAnalyticsRepository(drizzle);
      },
    },
    {
      provide: AnalyticsReportsService,
      inject: [ANALYTICS_REPOSITORY],
      useFactory: (repository: AnalyticsRepository) =>
        new AnalyticsReportsService(repository),
    },
    {
      provide: AnalyticsService,
      inject: [ANALYTICS_REPOSITORY],
      useFactory: (repository: AnalyticsRepository) =>
        new AnalyticsService(repository),
    },
  ],
})
export class AnalyticsModule {}
