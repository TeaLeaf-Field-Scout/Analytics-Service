import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';
import { DRIZZLE_CONNECTION_CONFIG } from './../src/database/drizzle.connection.js';
import { DATABASE_READINESS_PROBE } from './../src/health.controller.js';

describe('Application routes (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    vi.stubEnv('ANALYTICS_DATA_SOURCE', 'fixture');
    vi.stubEnv('ANALYTICS_DB_ENABLED', 'false');
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  it('/ (GET)', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('Hello World!');
  });

  it('/analytics/dashboard (GET)', () => {
    return request(app.getHttpServer())
      .get('/analytics/dashboard')
      .expect(200)
      .expect('Content-Type', /application\/json/)
      .expect({
        totalObservations: 33,
        verified: 5,
        awaitingReview: 15,
        confirmedDiagnoses: 2,
      });
  });

  it.each(['/health', '/api/v1/health'])('%s (GET)', async (path) => {
    await request(app.getHttpServer())
      .get(path)
      .expect(200)
      .expect('Cache-Control', 'private, no-store')
      .expect('Content-Type', /application\/json/)
      .expect({
        status: 'ok',
        service: 'analytics',
        mode: 'fixture',
      });
  });

  it('/ready (GET) returns 200 with database disabled in fixture mode', () => {
    return request(app.getHttpServer())
      .get('/ready')
      .expect(200)
      .expect('Cache-Control', 'private, no-store')
      .expect('Content-Type', /application\/json/)
      .expect({
        status: 'ok',
        service: 'analytics',
        mode: 'fixture',
        ready: true,
        dependencies: { database: 'disabled' },
      });
  });

  it('/ready (GET) returns 200 when postgres dependency is healthy', async () => {
    vi.stubEnv('ANALYTICS_DATA_SOURCE', 'postgres');
    vi.stubEnv('ANALYTICS_DB_ENABLED', 'true');
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DRIZZLE_CONNECTION_CONFIG)
      .useValue(null)
      .overrideProvider(DATABASE_READINESS_PROBE)
      .useValue({ isReady: async () => true })
      .compile();
    const pgApp = mod.createNestApplication();
    await pgApp.init();
    try {
      await request(pgApp.getHttpServer())
        .get('/ready')
        .expect(200)
        .expect('Cache-Control', 'private, no-store')
        .expect({
          status: 'ok',
          service: 'analytics',
          mode: 'postgres',
          ready: true,
          dependencies: { database: 'ok' },
        });
    } finally {
      await pgApp.close();
    }
  });

  it('/ready (GET) returns 503 when postgres dependency is unavailable', async () => {
    vi.stubEnv('ANALYTICS_DATA_SOURCE', 'postgres');
    vi.stubEnv('ANALYTICS_DB_ENABLED', 'true');
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DRIZZLE_CONNECTION_CONFIG)
      .useValue(null)
      .overrideProvider(DATABASE_READINESS_PROBE)
      .useValue({ isReady: async () => false })
      .compile();
    const pgApp = mod.createNestApplication();
    await pgApp.init();
    try {
      await request(pgApp.getHttpServer())
        .get('/ready')
        .expect(503)
        .expect('Cache-Control', 'private, no-store')
        .expect({
          status: 'unavailable',
          service: 'analytics',
          mode: 'postgres',
          ready: false,
          dependencies: { database: 'unavailable' },
        });
    } finally {
      await pgApp.close();
    }
  });

  afterEach(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });
});
