import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';

describe('Fixture Analytics reports (e2e)', () => {
  let app: INestApplication<App>;
  const prefix = '/api/v1/analytics/';
  const reports = [
    'dashboard',
    'estates',
    'divisions',
    'observations',
    'diseases',
    'suspected-vs-confirmed',
    'bottlenecks',
    'filters',
    'freshness',
  ];

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => app.close());

  it('blocks every fixture route with a missing or production mode', async () => {
    const endpoints = [
      '/analytics/dashboard',
      ...reports.map((report) => prefix + report),
      ...reports
        .filter((report) => report !== 'dashboard')
        .map((report) => '/analytics/' + report),
    ];
    try {
      for (const mode of [undefined, 'production']) {
        vi.stubEnv('NODE_ENV', mode);
        for (const endpoint of endpoints) {
          const result = await request(app.getHttpServer())
            .get(endpoint)
            .expect(503);
          expect(result.body.error.code).toBe('ANALYTICS_UNAVAILABLE');
        }
        await request(app.getHttpServer()).get('/').expect(200, 'Hello World!');
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(reports)(
    'serves %s with synthetic snapshot metadata',
    async (report) => {
      const response = await request(app.getHttpServer())
        .get(prefix + report)
        .expect(200)
        .expect('Cache-Control', 'private, no-store');
      expect(response.body).toMatchObject({
        meta: {
          snapshotId: 'practice-v1',
          demo: true,
          timezone: 'Asia/Colombo',
        },
      });
      if (report !== 'dashboard')
        await request(app.getHttpServer())
          .get('/analytics/' + report)
          .expect(200, response.body);
    },
  );

  it('keeps metrics, weekly trend, group totals and queue consistent', async () => {
    const dashboard = await request(app.getHttpServer())
      .get(prefix + 'dashboard')
      .expect(200);
    expect(dashboard.body).toMatchObject({
      totalObservations: 33,
      verified: 5,
      awaitingReview: 15,
      confirmedDiagnoses: 2,
      expertReferrals: 6,
      reviewed: 18,
      countsByStatus: { submitted: 9, flagged: 12 },
    });
    const stats = await request(app.getHttpServer())
      .get(prefix + 'observations?granularity=week')
      .expect(200);
    expect(stats.body.trend.plan.granularity).toBe('week');
    expect(
      stats.body.trend.buckets.map((row: { count: number }) => row.count),
    ).toEqual([0, 6, 14, 13, 0]);
    const estates = await request(app.getHttpServer())
      .get(prefix + 'estates?sort=totalObservations&direction=desc')
      .expect(200);
    expect(
      estates.body.rows.map(
        (row: { totalObservations: number }) => row.totalObservations,
      ),
    ).toEqual([17, 16]);
    const divisions = await request(app.getHttpServer())
      .get(prefix + 'divisions?estateId=est-02&divisionId=div-04')
      .expect(200);
    expect(divisions.body.rows).toMatchObject([
      { id: 'div-04', estateId: 'est-02' },
    ]);
    const queue = await request(app.getHttpServer())
      .get(prefix + 'bottlenecks')
      .expect(200);
    expect(queue.body).toMatchObject({
      open: 15,
      pendingCorrectionApprovals: 1,
    });
    expect(queue.body.queue.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'obs-09', status: 'submitted', overdue: true }),
      ]),
    );
  });

  it('separates suspected and confirmed disease/date populations and linked referral states', async () => {
    const comparison = await request(app.getHttpServer())
      .get(
        prefix +
          'suspected-vs-confirmed?period=custom&from=2026-10-21&to=2026-10-21&diseaseId=disease-01',
      )
      .expect(200);
    expect(comparison.body).toMatchObject({
      confirmedDiagnoses: 1,
      diagnoses: {
        rows: [{ observationId: 'obs-28', disease: { id: 'disease-01' } }],
      },
      trend: { buckets: [{ suspected: 0, confirmed: 1 }] },
    });
    const captured = await request(app.getHttpServer())
      .get(
        prefix +
          'suspected-vs-confirmed?period=custom&from=2026-10-15&to=2026-10-18&diseaseId=disease-02',
      )
      .expect(200);
    expect(captured.body.confirmedDiagnoses).toBe(0);
    const baseline = await request(app.getHttpServer())
      .get(prefix + 'suspected-vs-confirmed')
      .expect(200);
    expect(baseline.body).toMatchObject({
      confirmedDiagnoses: 2,
      awaitingDiagnosis: { total: 2 },
      unlinkedReferrals: { total: 2 },
    });
    const diseases = await request(app.getHttpServer())
      .get(prefix + 'diseases?diseaseId=disease-107')
      .expect(200);
    expect(diseases.body.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'disease-107',
          suspected: 11,
          percentage: 100,
        }),
      ]),
    );
  });

  it('preserves totals when status columns are hidden and safely renders an empty date window', async () => {
    const filtered = await request(app.getHttpServer())
      .get(prefix + 'filters?statuses=&measure=confirmed&query=div-04')
      .expect(200);
    expect(filtered.body).toMatchObject({
      applied: { statuses: [], measure: 'confirmed' },
      rows: [{ id: 'div-04', totalObservations: 8 }],
    });
    expect(filtered.body.options.diseases).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'disease-107' })]),
    );
    const empty = await request(app.getHttpServer())
      .get(prefix + 'observations?period=custom&from=2025-10-21&to=2025-10-21')
      .expect(200);
    expect(empty.body).toMatchObject({
      totalObservations: 0,
      awaitingReviewRatePercent: 0,
      flagRatePercent: 0,
      trend: { buckets: [{ count: 0 }] },
    });
  });

  it.each([
    [
      'observations?period=custom&from=2026-02-30&to=2026-03-01',
      400,
      'VALIDATION_ERROR',
    ],
    ['dashboard?scope=authorized', 400, 'VALIDATION_ERROR'],
    ['diseases?diseaseId=unknown', 400, 'VALIDATION_ERROR'],
    ['filters?statuses=verified,verified', 400, 'VALIDATION_ERROR'],
    ['divisions?estateId=est-01&divisionId=div-04', 400, 'VALIDATION_ERROR'],
    ['estates?estateId=unknown', 403, 'FORBIDDEN'],
    ['divisions?sort=verified', 400, 'VALIDATION_ERROR'],
    ['dashboard?period=7&period=30', 400, 'VALIDATION_ERROR'],
    ['freshness?period=7', 400, 'VALIDATION_ERROR'],
    ['dashboard?version=missing', 409, 'SNAPSHOT_EXPIRED'],
  ] as const)('validates %s', async (url, status, code) => {
    const response = await request(app.getHttpServer())
      .get(prefix + url)
      .set('x-correlation-id', 'test-correlation')
      .expect(status);
    expect(response.body).toMatchObject({
      error: { code, correlationId: 'test-correlation' },
    });
  });

  it.each([
    ['bottlenecks', 'queue'],
    ['suspected-vs-confirmed', 'diagnoses'],
  ])('pages %s with a scoped cursor', async (report, key) => {
    const first = await request(app.getHttpServer())
      .get(prefix + report + '?limit=1')
      .expect(200);
    const page = first.body[key] as {
      rows: { id: string }[];
      nextCursor: string;
    };
    expect(page.rows).toHaveLength(1);
    expect(page.nextCursor).toBeTruthy();
    const second = await request(app.getHttpServer())
      .get(prefix + report)
      .query({ limit: 1, cursor: page.nextCursor })
      .expect(200);
    expect(second.body[key].rows[0].id).not.toBe(page.rows[0].id);
    await request(app.getHttpServer())
      .get(prefix + report)
      .query({ period: '7', cursor: page.nextCursor })
      .expect(400);
  });

  it('does not change source timestamps when checking freshness again', async () => {
    const first = await request(app.getHttpServer())
      .get(prefix + 'freshness')
      .expect(200);
    await request(app.getHttpServer())
      .get(prefix + 'freshness')
      .expect(200, first.body);
    expect(first.body).toMatchObject({
      summary: { total: 3, fresh: 1, delayed: 1, unknown: 1 },
      datasets: expect.arrayContaining([
        expect.objectContaining({
          id: 'cases',
          updatedAt: null,
          ageHours: null,
          status: 'unknown',
        }),
      ]),
    });
  });
});
