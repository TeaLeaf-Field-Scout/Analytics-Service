import { Test, TestingModule } from '@nestjs/testing';
import { AnalyticsModule } from '../analytics.module.js';
import { FixtureAnalyticsRepository } from '../infrastructure/fixture-analytics.repository.js';
import { ANALYTICS_REPOSITORY } from './analytics.repository.js';
import type {
  AnalyticsRepository,
  DashboardDataset,
  DashboardReadRequest,
} from './analytics.repository.js';
import { AnalyticsService } from './analytics.service.js';

const fixtureRequest = {
  scope: { kind: 'fixture-only' },
} satisfies DashboardReadRequest;

describe('AnalyticsService', () => {
  let module: TestingModule;
  let service: AnalyticsService;

  beforeEach(async () => {
    module = await Test.createTestingModule({
      imports: [AnalyticsModule],
    }).compile();

    service = module.get<AnalyticsService>(AnalyticsService);
  });

  afterEach(async () => {
    await module.close();
  });

  it('wires the fixture adapter to the repository token', () => {
    expect(
      module.get<AnalyticsRepository>(ANALYTICS_REPOSITORY),
    ).toBeInstanceOf(FixtureAnalyticsRepository);
  });

  it('returns the practice dashboard counts', async () => {
    expect(await service.getDashboard(fixtureRequest)).toEqual({
      totalObservations: 33,
      verified: 5,
      awaitingReview: 15,
      confirmedDiagnoses: 2,
    });
  });

  it('returns a fresh dashboard object on each call', async () => {
    const dashboard = await service.getDashboard(fixtureRequest);
    dashboard.verified = 0;

    expect((await service.getDashboard(fixtureRequest)).verified).toBe(5);
  });

  it('uses a substituted provider and recalculates when its records change', async () => {
    const empty: DashboardDataset = {
      observations: [],
      diagnoses: [],
      snapshot: {
        version: 'test-v1',
        demo: true,
        asOf: null,
        checkedAt: null,
        lastFullRefreshAt: null,
      },
    };
    const readDashboard = vi
      .fn<AnalyticsRepository['readDashboard']>()
      .mockResolvedValueOnce(empty)
      .mockResolvedValueOnce({
        ...empty,
        observations: [
          {
            id: 'obs-1',
            divisionId: 'div-1',
            observedOn: '2026-10-01',
            status: 'resubmitted',
          },
          {
            id: 'obs-2',
            divisionId: 'div-1',
            observedOn: '2026-10-02',
            status: 'verified',
          },
        ],
        diagnoses: [
          {
            id: 'dx-1',
            referralId: 'ref-1',
            diseaseId: 'new-catalog-id',
            status: 'confirmed',
            recordedOn: '2026-10-03',
            confirmedOn: '2026-10-04',
          },
          {
            id: 'dx-2',
            referralId: 'ref-2',
            diseaseId: 'new-catalog-id',
            status: 'pending',
            recordedOn: '2026-10-03',
          },
        ],
      });
    const overrideModule = await Test.createTestingModule({
      imports: [AnalyticsModule],
    })
      .overrideProvider(ANALYTICS_REPOSITORY)
      .useValue({ readDashboard } satisfies Pick<
        AnalyticsRepository,
        'readDashboard'
      >)
      .compile();

    try {
      const useCase = overrideModule.get(AnalyticsService);
      const request: DashboardReadRequest = {
        scope: { kind: 'authorized', estateIds: ['est-1'] },
        period: { from: '2026-10-01', to: '2026-10-04' },
        version: 'test-v1',
      };
      expect(await useCase.getDashboard(request)).toEqual({
        totalObservations: 0,
        verified: 0,
        awaitingReview: 0,
        confirmedDiagnoses: 0,
      });
      expect(await useCase.getDashboard(request)).toEqual({
        totalObservations: 2,
        verified: 1,
        awaitingReview: 1,
        confirmedDiagnoses: 1,
      });
      expect(readDashboard).toHaveBeenCalledTimes(2);
      expect(readDashboard).toHaveBeenLastCalledWith(request);
    } finally {
      await overrideModule.close();
    }
  });
});
