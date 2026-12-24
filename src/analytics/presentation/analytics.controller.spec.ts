import { Test, TestingModule } from '@nestjs/testing';
import { AnalyticsController } from './analytics.controller.js';
import { AnalyticsService } from '../application/analytics.service.js';
import type { DashboardResponseDto } from '../application/dashboard-response.dto.js';
import { ANALYTICS_LOCAL_SCOPE } from '../application/analytics.repository.js';

describe('AnalyticsController', () => {
  let controller: AnalyticsController;
  const getDashboard = vi.fn<AnalyticsService['getDashboard']>();

  beforeEach(async () => {
    getDashboard.mockReset();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AnalyticsController],
      providers: [
        { provide: AnalyticsService, useValue: { getDashboard } },
        { provide: ANALYTICS_LOCAL_SCOPE, useValue: { kind: 'fixture-only' } },
      ],
    }).compile();

    controller = module.get<AnalyticsController>(AnalyticsController);
  });

  it('returns the dashboard supplied by the service', async () => {
    const dashboard: DashboardResponseDto = {
      totalObservations: 10,
      verified: 3,
      awaitingReview: 4,
      confirmedDiagnoses: 1,
    };
    getDashboard.mockResolvedValue(dashboard);

    expect(await controller.getDashboard()).toBe(dashboard);
    expect(getDashboard).toHaveBeenCalledTimes(1);
    expect(getDashboard).toHaveBeenCalledWith({
      scope: { kind: 'fixture-only' },
    });
  });
});
