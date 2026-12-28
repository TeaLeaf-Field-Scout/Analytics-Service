import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';

describe('Application routes (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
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

  it('/ready (GET)', () => {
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
      });
  });

  afterEach(async () => {
    await app.close();
  });
});
