import { Module } from '@nestjs/common';
import {
  DASHBOARD_AUTHORITY,
  EXACT_DASHBOARD_REPOSITORY,
  type DashboardAuthority,
} from './application/exact-pair-authorization.js';
import { ExactDashboardService, type ExactDashboardRepository } from './application/exact-dashboard.service.js';
import { EffectiveDashboardRepository, PracticeDashboardEvidence } from './infrastructure/effective-dashboard.repository.js';
import { FixtureAnalyticsRepository } from './infrastructure/fixture-analytics.repository.js';
import {
  SyntheticDashboardAuthority,
  syntheticDashboardEnabled,
} from './infrastructure/synthetic-dashboard-authority.js';
import { ExactDashboardController } from './presentation/exact-dashboard.controller.js';

export function exactDashboardProviders(
  enabled = syntheticDashboardEnabled,
  decorate: (authority: DashboardAuthority) => DashboardAuthority = authority => authority,
) {
  return [
    {
      provide: DASHBOARD_AUTHORITY,
      useFactory: () => {
        if (!enabled(process.env)) {
          throw new Error('Synthetic exact Dashboard is disabled.');
        }
        return decorate(new SyntheticDashboardAuthority(process.env, enabled));
      },
    },
    {
      provide: EXACT_DASHBOARD_REPOSITORY,
      useFactory: () => new EffectiveDashboardRepository(
        new FixtureAnalyticsRepository(), new PracticeDashboardEvidence(),
      ),
    },
    {
      provide: ExactDashboardService,
      inject: [EXACT_DASHBOARD_REPOSITORY, DASHBOARD_AUTHORITY],
      useFactory: (repository: ExactDashboardRepository, authority: DashboardAuthority) =>
        new ExactDashboardService(repository, authority),
    },
  ];
}

@Module({ controllers: [ExactDashboardController], providers: exactDashboardProviders() })
export class ExactDashboardModule {}
