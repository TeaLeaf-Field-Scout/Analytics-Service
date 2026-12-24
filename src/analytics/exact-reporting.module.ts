import { Module, type DynamicModule } from '@nestjs/common';
import {
  DASHBOARD_AUTHORITY, EXACT_DASHBOARD_REPOSITORY, type DashboardAuthority,
} from './application/exact-pair-authorization.js';
import type { ExactDashboardRepository } from './application/exact-dashboard.service.js';
import { ExactDivisionReportService } from './application/exact-division-report.service.js';
import { ExactFiltersReportService } from './application/exact-filters-report.service.js';
import { ExactBottlenecksReportService } from './application/exact-bottlenecks-report.service.js';
import { ExactComparisonReportService } from './application/exact-comparison-report.service.js';
import { ExactDiseaseReportService } from './application/exact-disease-report.service.js';
import { ExactObservationReportService } from './application/exact-observation-report.service.js';
import { ExactEstateExportService } from './application/exact-estate-export.service.js';
import { ExactEstateReportProjection, ExactEstateReportService } from './application/exact-estate-report.service.js';
import { exactDashboardProviders } from './exact-dashboard.module.js';
import { composeSyntheticEstateExport, withSyntheticEstateExportClaims } from './infrastructure/synthetic-estate-export.js';
import { ExactEstateExportController } from './presentation/exact-estate-pdf.controller.js';
import { syntheticExactReportingEnabled, syntheticExactEstateExportFormats } from './infrastructure/synthetic-exact-reporting-mode.js';
import { ExactDashboardController } from './presentation/exact-dashboard.controller.js';
import { ExactDivisionReportController } from './presentation/exact-division-report.controller.js';
import { ExactFiltersReportController } from './presentation/exact-filters-report.controller.js';
import { ExactBottlenecksReportController } from './presentation/exact-bottlenecks-report.controller.js';
import { ExactComparisonReportController } from './presentation/exact-comparison-report.controller.js';
import { ExactDiseaseReportController } from './presentation/exact-disease-report.controller.js';
import { ExactObservationReportController } from './presentation/exact-observation-report.controller.js';
import { ExactEstateReportController } from './presentation/exact-estate-report.controller.js';

@Module({
  controllers: [
    ExactDashboardController, ExactEstateReportController, ExactDivisionReportController,
    ExactObservationReportController, ExactDiseaseReportController, ExactComparisonReportController, ExactBottlenecksReportController, ExactFiltersReportController,
  ],
  providers: [
    ...exactDashboardProviders(syntheticExactReportingEnabled, authority =>
      syntheticExactEstateExportFormats(process.env).length ? withSyntheticEstateExportClaims(authority) : authority),
    {
      provide: ExactEstateReportProjection,
      inject: [EXACT_DASHBOARD_REPOSITORY],
      useFactory: (repository: ExactDashboardRepository) => new ExactEstateReportProjection(repository),
    },
    {
      provide: ExactEstateReportService,
      inject: [
        EXACT_DASHBOARD_REPOSITORY, DASHBOARD_AUTHORITY, ExactEstateReportProjection,
        { token: ExactEstateExportService, optional: true },
      ],
      useFactory: (repository: ExactDashboardRepository, authority: DashboardAuthority,
        projection: ExactEstateReportProjection, exports?: ExactEstateExportService) =>
        new ExactEstateReportService(repository, authority, projection, exports),
    },
    {
      provide: ExactDivisionReportService,
      inject: [EXACT_DASHBOARD_REPOSITORY, DASHBOARD_AUTHORITY],
      useFactory: (repository: ExactDashboardRepository, authority: DashboardAuthority) =>
        new ExactDivisionReportService(repository, authority),
    },
    {
      provide: ExactObservationReportService,
      inject: [EXACT_DASHBOARD_REPOSITORY, DASHBOARD_AUTHORITY],
      useFactory: (repository: ExactDashboardRepository, authority: DashboardAuthority) =>
        new ExactObservationReportService(repository, authority),
    },
    {
      provide: ExactDiseaseReportService,
      inject: [EXACT_DASHBOARD_REPOSITORY, DASHBOARD_AUTHORITY],
      useFactory: (repository: ExactDashboardRepository, authority: DashboardAuthority) =>
        new ExactDiseaseReportService(repository, authority),
    },
    {
      provide: ExactComparisonReportService,
      inject: [EXACT_DASHBOARD_REPOSITORY, DASHBOARD_AUTHORITY],
      useFactory: (repository: ExactDashboardRepository, authority: DashboardAuthority) =>
        new ExactComparisonReportService(repository, authority),
    },
    {
      provide: ExactFiltersReportService,
      inject: [EXACT_DASHBOARD_REPOSITORY, DASHBOARD_AUTHORITY],
      useFactory: (repository: ExactDashboardRepository, authority: DashboardAuthority) =>
        new ExactFiltersReportService(repository, authority),
    },
    {
      provide: ExactBottlenecksReportService,
      inject: [EXACT_DASHBOARD_REPOSITORY, DASHBOARD_AUTHORITY],
      useFactory: (repository: ExactDashboardRepository, authority: DashboardAuthority) =>
        new ExactBottlenecksReportService(repository, authority),
    },
  ],
})
export class ExactReportingModule {
  static withExports(): DynamicModule {
    const formats = () => syntheticExactEstateExportFormats(process.env);
    if (!formats().length) throw new Error('Synthetic Estate export is disabled.');
    return {
      module: ExactReportingModule,
      controllers: [ExactEstateExportController],
      providers: [{
        provide: ExactEstateExportService,
        inject: [EXACT_DASHBOARD_REPOSITORY, DASHBOARD_AUTHORITY, ExactEstateReportProjection],
        useFactory: (repository: ExactDashboardRepository, authority: DashboardAuthority, projection: ExactEstateReportProjection) =>
          composeSyntheticEstateExport(repository, authority, () => formats().length > 0, projection, formats),
      }],
    };
  }
}
