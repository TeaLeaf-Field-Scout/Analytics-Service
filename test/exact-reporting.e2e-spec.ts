import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { ExactReportingModule } from '../src/analytics/exact-reporting.module.js';

const prefix = '/api/v1/analytics/';
const token = 'Bearer phase2c-allow';
let app: INestApplication<App>;
beforeAll(async () => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('ANALYTICS_DATA_SOURCE', 'fixture');
  vi.stubEnv('ANALYTICS_DB_ENABLED', 'false');
  vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_REPORTING', 'true');
  vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_DASHBOARD', undefined);
  vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_ESTATE_EXPORT', undefined);
  vi.stubEnv('ANALYTICS_EXPORT_LOCAL', undefined);
  vi.stubEnv('ANALYTICS_EXPORT_TRIAL', undefined);
  vi.stubEnv('ANALYTICS_POSTGRES_PROFILE', undefined);
  const module = await Test.createTestingModule({ imports: [ExactReportingModule] }).compile();
  app = module.createNestApplication();
  await app.init();
});
afterAll(async () => {
  try { await app?.close(); } finally { vi.unstubAllEnvs(); }
});

it('returns scoped Filters metadata, preserves preview controls and rejects cross-report snapshots', async () => {
  const server = app.getHttpServer();
  const path = prefix + 'filters';
  const filters = { estateId: 'est-01', divisionId: 'div-01', statuses: '', measure: 'both' };
  const response = await request(server).get(path).query(filters).set('Authorization', token)
    .expect('x-analytics-mode', 'protected-synthetic-filters').expect('cache-control', 'private, no-store').expect(200);
  expect(response.body.options.divisions).toEqual([expect.objectContaining({ id: 'div-01', estateId: 'est-01' })]);
  expect(response.body.applied).toMatchObject({ statuses: [], measure: 'both' });
  expect(response.body).not.toHaveProperty('viewToken');
  const version = response.body.meta.snapshotId;
  await request(server).get(path).query({ ...filters, version }).set('Authorization', token).expect(200);
  await request(server).get(path).query({ ...filters, version, period: '7' }).set('Authorization', token).expect(409);
  await request(server).get(prefix + 'divisions').query({ version }).set('Authorization', token).expect(409);
  const denied = await request(server).get(path).query({ diseaseId: 'unknown' }).set('Authorization', token).expect(403);
  expect(denied.body).not.toHaveProperty('options');
  await request(server).get(path).expect(401);
  await request(server).post(path).set('Authorization', token).expect(404);
});

it('opens the two canonical reads with distinct mode markers and snapshot IDs', async () => {
  const server = app.getHttpServer();
  const dashboard = await request(server).get(prefix + 'dashboard').set('Authorization', token)
    .expect('x-analytics-mode', 'protected-synthetic-dashboard').expect(200);
  const estates = await request(server).get(prefix + 'estates').set('Authorization', token)
    .expect('x-analytics-mode', 'protected-synthetic-estates').expect('cache-control', 'private, no-store').expect(200);
  expect(estates.body.meta).toMatchObject({ demo: true, asOf: dashboard.body.meta.asOf, snapshotId: expect.stringMatching(/^estate-/) });
  expect(estates.body.rows.map((row: { id: string }) => row.id)).toEqual(['est-01']);
  expect(estates.body.totals.totalObservations).toBe(dashboard.body.totalObservations);
  await request(server).get(prefix + 'estates').query({ version: dashboard.body.meta.snapshotId })
    .set('Authorization', token).expect(409);
});

it('returns the protected Division DTO and rejects foreign or changed-filter versions', async () => {
  const server = app.getHttpServer();
  const path = prefix + 'divisions';
  const response = await request(server).get(path).set('Authorization', token)
    .expect('x-analytics-mode', 'protected-synthetic-divisions').expect('cache-control', 'private, no-store').expect(200);
  expect(response.body.rows).toEqual([expect.objectContaining({ estateId: 'est-01', id: 'div-01' })]);
  expect(response.body.estates).toEqual([expect.objectContaining({ id: 'est-01' })]);
  expect(response.body).not.toHaveProperty('nextCursor');
  const version = response.body.meta.snapshotId;
  expect(version).toMatch(/^division-/);
  await request(server).get(path).query({ version }).set('Authorization', token).expect(200);
  await request(server).get(path).query({ version, period: '7' }).set('Authorization', token).expect(409);
  const estates = await request(server).get(prefix + 'estates').set('Authorization', token).expect(200);
  await request(server).get(path).query({ version: estates.body.meta.snapshotId }).set('Authorization', token).expect(409);
  await request(server).get(path).query({ version: 'practice-v1' }).set('Authorization', token).expect(409);
});

it('denies Division cross-pair and caller-supplied grants at HTTP ingress', async () => {
  const server = app.getHttpServer();
  const path = prefix + 'divisions';
  await request(server).get(path).set('X-Role', 'Administrator')
    .set('X-Scope', '{"estateId":"est-02","divisionId":"div-03"}').expect(401);
  const denied = await request(server).get(path).query({ estateId: 'est-01', divisionId: 'div-03' })
    .set('Authorization', 'Bearer phase2c-multiple').expect(403);
  expect(denied.body).not.toHaveProperty('rows');
  expect(denied.body).not.toHaveProperty('estates');
});

it('returns only scoped Observation rows and pins the filtered view at HTTP ingress', async () => {
  const server = app.getHttpServer();
  const path = prefix + 'observations';
  const filters = { estateId: 'est-01', divisionId: 'div-01', period: '30', granularity: 'week' };
  const first = await request(server).get(path).query(filters).set('Authorization', token)
    .expect('cache-control', 'private, no-store').expect('x-analytics-mode', 'protected-synthetic-observations').expect(200);
  expect(first.body.rows.length).toBeGreaterThan(0);
  expect(first.body.rows).toHaveLength(first.body.totalObservations);
  expect(first.body.rows.every((row: { estateId: string; divisionId: string }) =>
    row.estateId === 'est-01' && row.divisionId === 'div-01')).toBe(true);
  await request(server).get(path).query({ ...filters, version: first.body.meta.snapshotId })
    .set('Authorization', token).expect(200);
  await request(server).get(path).query({ ...filters, period: '7', version: first.body.meta.snapshotId })
    .set('Authorization', token).expect(409);
});

it('hides rows on cross-pair, unverified and unsupported identifier requests', async () => {
  const server = app.getHttpServer();
  const path = prefix + 'observations';
  await request(server).get(path).set('X-Role', 'Administrator').expect(401);
  const denied = await request(server).get(path).query({ estateId: 'est-01', divisionId: 'div-03' })
    .set('Authorization', 'Bearer phase2c-multiple').expect(403);
  expect(denied.body).not.toHaveProperty('rows');
  expect(denied.body).not.toHaveProperty('totalObservations');
  await request(server).get(path).query({ observationId: 'obs-01' }).set('Authorization', token).expect(400);
});

it('serves the protected Disease DTO and refuses snapshots from all other report routes', async () => {
  const server = app.getHttpServer();
  const response = await request(server).get(prefix + 'diseases').set('Authorization', token)
    .expect('x-analytics-mode', 'protected-synthetic-diseases').expect('cache-control', 'private, no-store').expect(200);
  expect(response.body.divisions).toEqual([expect.objectContaining({ id: 'div-01', estateId: 'est-01' })]);
  expect(response.body.rows.length).toBeGreaterThan(0);
  expect(response.body.rows.every((row: { suspected: number; confirmed: number }) => row.suspected > 0 && row.confirmed === 0)).toBe(true);
  for (const report of ['dashboard', 'estates', 'divisions', 'observations']) {
    const previous = await request(server).get(prefix + report).set('Authorization', token).expect(200);
    await request(server).get(prefix + 'diseases').query({ version: previous.body.meta.snapshotId })
      .set('Authorization', token).expect(409);
  }
});

it('fails closed on cross-pairs and unverified Disease requests', async () => {
  const server = app.getHttpServer();
  const denied = await request(server).get(prefix + 'diseases').query({ estateId: 'est-01', divisionId: 'div-03' })
    .set('Authorization', 'Bearer phase2c-multiple').expect(403);
  expect(denied.body).not.toHaveProperty('rows');
  await request(server).get(prefix + 'diseases').set('X-Role', 'Administrator').expect(401);
});

it('returns canonical scoped comparison data and rejects snapshots from the previous five reports', async () => {
  const server = app.getHttpServer();
  const path = prefix + 'suspected-vs-confirmed';
  const response = await request(server).get(path).set('Authorization', token)
    .expect('x-analytics-mode', 'protected-synthetic-suspected-vs-confirmed').expect('cache-control', 'private, no-store').expect(200);
  expect(response.body.meta.snapshotId).toMatch(/^comparison-/);
  expect(response.body.confirmedDiagnoses).toBe(0);
  expect(response.body.byDisease.length).toBeGreaterThan(0);
  for (const previous of ['dashboard', 'estates', 'divisions', 'observations', 'diseases']) {
    const previousReport = await request(server).get(prefix + previous).set('Authorization', token).expect(200);
    await request(server).get(path).query({ version: previousReport.body.meta.snapshotId }).set('Authorization', token).expect(409);
  }
});

it('rejects cross-pairs, unverified callers and unrelated comparison cursors', async () => {
  const server = app.getHttpServer();
  const path = prefix + 'suspected-vs-confirmed';
  await request(server).get(path).set('X-Role', 'Administrator').expect(401);
  const denied = await request(server).get(path).query({ estateId: 'est-01', divisionId: 'div-03' })
    .set('Authorization', 'Bearer phase2c-multiple').expect(403);
  expect(denied.body).not.toHaveProperty('byDisease');
  expect(denied.body).not.toHaveProperty('diagnoses');
  await request(server).get(path).query({ cursor: 'unrelated' }).set('Authorization', token).expect(400);
});

it('returns neutral scoped Bottlenecks data and rejects every previous report version', async () => {
  const server = app.getHttpServer();
  const path = prefix + 'bottlenecks';
  const response = await request(server).get(path).set('Authorization', token)
    .expect('cache-control', 'private, no-store').expect('x-analytics-mode', 'protected-synthetic-bottlenecks').expect(200);
  expect(response.body.open).toBeGreaterThan(0);
  expect(response.body.queue.rows[0]).toMatchObject({ estateId: 'est-01', divisionId: 'div-01' });
  expect(response.body.queue.rows[0]).not.toHaveProperty('overdue');
  expect(response.body).not.toHaveProperty('waitingOverSevenDays');
  for (const report of ['dashboard', 'estates', 'divisions', 'observations', 'diseases', 'suspected-vs-confirmed']) {
    const old = await request(server).get(prefix + report).set('Authorization', token).expect(200);
    await request(server).get(path).query({ version: old.body.meta.snapshotId }).set('Authorization', token).expect(409);
  }
});

it('rejects foreign cursors, cross-pairs and caller-supplied grants', async () => {
  const server = app.getHttpServer();
  const path = prefix + 'bottlenecks';
  await request(server).get(path).set('X-Role', 'Administrator').expect(401);
  const denied = await request(server).get(path).query({ estateId: 'est-01', divisionId: 'div-03' })
    .set('Authorization', 'Bearer phase2c-multiple').expect(403);
  expect(denied.body).not.toHaveProperty('queue');
  await request(server).get(path).query({ cursor: 'unrelated' }).set('Authorization', token).expect(400);
});

it('ignores caller role and scope headers and rejects a cross-pair filter', async () => {
  const server = app.getHttpServer();
  await request(server).get(prefix + 'estates').set('X-Role', 'Administrator')
    .set('X-Scope', '{"estateId":"est-02","divisionId":"div-03"}').expect(401);
  const denied = await request(server).get(prefix + 'estates').query({ estateId: 'est-01', divisionId: 'div-03' })
    .set('Authorization', 'Bearer phase2c-multiple').expect(403);
  expect(denied.body).not.toHaveProperty('rows');
});

it('denies legacy aliases, unconverted reads, exports and mutations', async () => {
  const server = app.getHttpServer();
  for (const screen of ['freshness', 'estates/export', 'bottlenecks/obs-01']) {
    await request(server).get(prefix + screen).set('Authorization', token).expect(404);
  }
  for (const path of ['/analytics/dashboard', '/analytics/estates', '/analytics/divisions', '/analytics/observations', '/analytics/diseases', '/analytics/suspected-vs-confirmed', '/analytics/bottlenecks', prefix + 'observations/obs-01', prefix + 'diseases/disease-01', prefix + 'diseases/catalogue']) {
    await request(server).get(path).set('Authorization', token).expect(404);
  }
  for (const path of ['estates', 'divisions', 'observations', 'diseases', 'suspected-vs-confirmed', 'bottlenecks', 'estates/export', 'events']) {
    await request(server).post(prefix + path).set('Authorization', token).send({}).expect(404);
  }
});
