import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { ExactDashboardModule } from '../src/analytics/exact-dashboard.module.js';

describe('Isolated protected Dashboard ingress', () => {
  let app: INestApplication<App>;
  const path = '/api/v1/analytics/dashboard';

  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_DASHBOARD', 'true');
    vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_ESTATE_EXPORT', 'true');
    vi.stubEnv('ANALYTICS_DATA_SOURCE', 'fixture');
    vi.stubEnv('ANALYTICS_DB_ENABLED', 'false');
    vi.stubEnv('ANALYTICS_EXPORT_LOCAL', undefined);
    vi.stubEnv('ANALYTICS_EXPORT_TRIAL', undefined);
    const module = await Test.createTestingModule({ imports: [ExactDashboardModule] }).compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    try { await app?.close(); } finally { vi.unstubAllEnvs(); }
  });

  it('returns a scoped and no-store Dashboard for the designated synthetic scenario', async () => {
    const response = await request(app.getHttpServer()).get(path)
      .set('Authorization', 'Bearer phase2c-allow').expect(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.headers['x-analytics-mode']).toBe('protected-synthetic-dashboard');
    expect(response.body.estateSummaries.map((row: { id: string }) => row.id)).toEqual(['est-01']);
  });

  it('returns the Dashboard DTO on a pinned snapshot and rejects a stale version', async () => {
    const initial = await request(app.getHttpServer()).get(path).set('Authorization', 'Bearer phase2c-allow').expect(200);
    const version = initial.body.meta.snapshotId;
    expect(version).toMatch(/^dashboard-/);
    const response = await request(app.getHttpServer()).get(path)
      .query({ estateId: 'est-01', divisionId: 'div-01', version, granularity: 'week' })
      .set('Authorization', 'Bearer phase2c-allow').expect(200);
    expect(response.body.meta).toMatchObject({
      snapshotId: version, asOf: '2026-10-24T15:00:00Z', timezone: 'Asia/Colombo', demo: true,
      period: { from: expect.any(String), to: expect.any(String) },
    });
    expect(response.body).toMatchObject({
      totalObservations: expect.any(Number), verified: expect.any(Number),
      awaitingReview: expect.any(Number), confirmedDiagnoses: expect.any(Number),
      trend: { plan: { granularity: 'week' }, buckets: expect.any(Array) }, suspectedByDisease: expect.any(Array),
      estateSummaries: [expect.objectContaining({ id: 'est-01', totalObservations: expect.any(Number) })],
    });
    for (const internal of ['inbox', 'audit', 'sessionId', 'authorizedPairs', 'lastFullRefreshAt']) {
      expect(response.body).not.toHaveProperty(internal);
      expect(response.body.meta).not.toHaveProperty(internal);
    }
    const expired = await request(app.getHttpServer()).get(path)
      .query({ version: 'missing-snapshot' }).set('Authorization', 'Bearer phase2c-allow').expect(409);
    expect(expired.body).not.toHaveProperty('totalObservations');
  });

  it.each([['phase2c-changed', 403], ['phase2c-release-unavailable', 503]] as const)(
    'does not release Dashboard data when the final authority check returns %s', async (credential, status) => {
      const response = await request(app.getHttpServer()).get(path)
        .set('Authorization', 'Bearer ' + credential).expect(status);
      expect(response.body).not.toHaveProperty('estateSummaries');
      expect(response.body).not.toHaveProperty('trend');
    },
  );

  it('does not trust caller-supplied roles, permissions or grants', async () => {
    await request(app.getHttpServer()).get(path)
      .set('X-Role', 'Administrator')
      .set('X-Permissions', 'analytics.report.read_scoped')
      .set('X-Scope', '{"estateId":"est-01","divisionId":"div-01"}')
      .expect(401);
  });

  it('keeps the legacy Dashboard route outside protected ingress', async () => {
    await request(app.getHttpServer()).get('/analytics/dashboard')
      .set('Authorization', 'Bearer phase2c-allow').expect(404);
  });

  it('registers no public revision mutation on protected Dashboard ingress', async () => {
    await request(app.getHttpServer()).post(path)
      .set('Authorization', 'Bearer phase2c-allow').send({ kind: 'correction-applied' }).expect(404);
  });

  it('keeps unconverted reports and exports outside protected ingress', async () => {
    const server = app.getHttpServer();
    const reports = [
      'estates', 'divisions', 'observations', 'diseases', 'suspected-vs-confirmed',
      'bottlenecks', 'filters', 'freshness',
    ];
    for (const prefix of ['/api/v1/analytics/', '/analytics/']) {
      for (const report of reports) {
        await request(server).get(prefix + report).set('Authorization', 'Bearer phase2c-allow').expect(404);
      }
    }
    for (const prefix of ['/api/v1/analytics/', '/analytics/']) {
      await request(server).post(prefix + 'estates/export')
        .set('Authorization', 'Bearer phase2h-allow').send({}).expect(404);
    }
  });
});
