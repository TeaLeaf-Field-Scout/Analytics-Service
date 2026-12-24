import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { ExactReportingModule } from '../src/analytics/exact-reporting.module.js';
import { EstateArtifactRenderer } from '../src/analytics/infrastructure/estate-artifact-renderer.js';
import { InMemoryExactEstateAudit } from '../src/analytics/infrastructure/synthetic-estate-export.js';
import { ReportError } from '../src/analytics/application/report-query.js';
import { estateExportPath, protectedReportingIngress } from '../src/analytics/presentation/protected-reporting-ingress.js';

const estates = '/api/v1/analytics/estates';
const allowed = 'Bearer phase2h-allow';
const filters = { estateId: 'est-01', divisionId: 'div-01', period: '30', sort: 'name' };
const bytes = Buffer.from('%PDF-mocked-HTTP-artifact');
let app: INestApplication<App>;

beforeEach(() => {
  const env = {
    NODE_ENV: 'test', ANALYTICS_DATA_SOURCE: 'fixture', ANALYTICS_DB_ENABLED: 'false',
    ANALYTICS_SYNTHETIC_EXACT_REPORTING: 'true', ANALYTICS_SYNTHETIC_EXACT_ESTATE_PDF: 'true',
    ANALYTICS_SYNTHETIC_EXACT_ESTATE_XLSX: undefined,
    ANALYTICS_SYNTHETIC_EXACT_ESTATE_EXPORT: undefined, ANALYTICS_SYNTHETIC_EXACT_DASHBOARD: undefined,
    ANALYTICS_POSTGRES_PROFILE: undefined, ANALYTICS_EXPORT_TRIAL: undefined, ANALYTICS_EXPORT_LOCAL: undefined,
  };
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
});
afterEach(async () => {
  await app?.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function server(pdf = true) {
  const model = await Test.createTestingModule({ imports: [pdf ? ExactReportingModule.withExports() : ExactReportingModule] }).compile();
  app = model.createNestApplication();
  app.use(protectedReportingIngress(pdf));
  await app.init();
  return request(app.getHttpServer());
}

async function issued(client: Awaited<ReturnType<typeof server>>) {
  const report = await client.get(estates).query(filters).set('Authorization', allowed).expect(200);
  expect(report.body.viewToken).toMatch(/^v1\./);
  return { format: 'pdf', filters, viewToken: report.body.viewToken, version: report.body.meta.snapshotId };
}

it('delivers bounded mocked PDF bytes only after confirmed synthetic audit', async () => {
  const commit = vi.spyOn(InMemoryExactEstateAudit.prototype, 'commit');
  const render = vi.spyOn(EstateArtifactRenderer.prototype, 'render').mockResolvedValue({
    buffer: bytes, bytes: bytes.length, sha256: 'mock', rowCount: 1,
  });
  const client = await server();
  const body = await issued(client);
  const output = await client.post(estateExportPath).set('Authorization', allowed)
    .set('Origin', 'http://127.0.0.1:5186').set('x-correlation-id', 'audit-test').send(body)
    .buffer(true).parse((stream, done) => {
      const chunks: Buffer[] = [];
      stream.on('data', chunk => chunks.push(Buffer.from(chunk)));
      stream.on('end', () => done(null, Buffer.concat(chunks)));
    }).expect(200).expect('Content-Type', 'application/pdf')
    .expect('Content-Disposition', /^attachment; filename="estate-overview-\d{8}\.pdf"$/)
    .expect('Content-Length', String(bytes.length)).expect('Cache-Control', 'private, no-store')
    .expect('X-Content-Type-Options', 'nosniff').expect('X-Analytics-Mode', 'protected-synthetic-estate-pdf');
  expect(output.body).toEqual(bytes);
  expect(render).toHaveBeenCalledOnce();
  expect(commit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    correlationId: 'audit-test', format: 'pdf', event: 'ready_for_delivery', snapshotId: body.version,
    exactPairs: [{ estateId: 'est-01', divisionId: 'div-01' }],
    view: expect.objectContaining({ report: 'estates' }),
  }));
  expect((commit.mock.contexts[0] as InMemoryExactEstateAudit).records()).toHaveLength(1);
});

it('withholds proofs and rejects POST when PDF opt-in is disabled', async () => {
  vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_ESTATE_PDF', undefined);
  const client = await server(false);
  for (const name of ['dashboard', 'estates', 'divisions', 'observations', 'diseases', 'suspected-vs-confirmed', 'bottlenecks', 'filters']) {
    const response = await client.get('/api/v1/analytics/' + name).set('Authorization', 'Bearer phase2c-allow')
      .expect(200).expect('X-Analytics-Mode', 'protected-synthetic-' + name);
    expect(response.body).not.toHaveProperty('viewToken');
  }
  await client.post(estateExportPath).set('Authorization', allowed).send({ format: 'pdf' }).expect(404);
});

it.each([
  ['phase2c-allow', 403], ['phase2c-export-only', 403], ['phase2c-denied', 403], ['phase2c-revoked', 401],
  ['phase2c-expired', 401], ['phase2c-empty', 403], ['phase2c-malformed', 503], ['phase2c-unavailable', 503],
] as const)('denies %s without rendering or auditing', async (scenario, status) => {
  const render = vi.spyOn(EstateArtifactRenderer.prototype, 'render');
  const commit = vi.spyOn(InMemoryExactEstateAudit.prototype, 'commit');
  const client = await server();
  const body = await issued(client);
  if (scenario === 'phase2c-allow') {
    const report = await client.get(estates).set('Authorization', 'Bearer ' + scenario).expect(200);
    expect(report.body).not.toHaveProperty('viewToken');
  }
  await client.post(estateExportPath).set('Authorization', 'Bearer ' + scenario).send(body).expect(status).expect('Content-Type', /json/);
  expect(render).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
});

it('rejects XLSX, invalid signatures, expired proofs, scope edits and altered sort before byte generation', async () => {
  const render = vi.spyOn(EstateArtifactRenderer.prototype, 'render');
  const commit = vi.spyOn(InMemoryExactEstateAudit.prototype, 'commit');
  const clock = vi.spyOn(Date, 'now');
  const now = Date.now();
  clock.mockReturnValue(now);
  const client = await server();
  const body = await issued(client);
  const post = (candidate: unknown) => client.post(estateExportPath).set('Authorization', allowed).send(candidate as object);
  await post({ ...body, format: 'xlsx' }).expect(400);
  await post({ ...body, viewToken: 'invalid' }).expect(400);
  const signatureEdit = body.viewToken.slice(0, -1) + (body.viewToken.endsWith('0') ? '1' : '0');
  await post({ ...body, viewToken: signatureEdit }).expect(400);
  await post({ ...body, filters: { ...filters, divisionId: 'div-02' } }).expect(403);
  await post({ ...body, filters: { ...filters, sort: 'verified' } }).expect(409);
  clock.mockReturnValue(now + 121_000);
  await post(body).expect(409).expect('Content-Type', /json/);
  expect(render).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
});

it.each(['AUDIT_UNAVAILABLE', 'AUDIT_COMMIT_UNCERTAIN'] as const)('withholds bytes for %s', async code => {
  vi.spyOn(EstateArtifactRenderer.prototype, 'render').mockResolvedValue({ buffer: bytes, bytes: bytes.length, sha256: 'mock', rowCount: 1 });
  const commit = vi.spyOn(InMemoryExactEstateAudit.prototype, 'commit').mockRejectedValue(new ReportError(503, code, 'Export audit is unavailable.'));
  const client = await server();
  const body = await issued(client);
  const response = await client.post(estateExportPath).set('Authorization', allowed).send(body).expect(503).expect('Content-Type', /json/);
  expect(response.body.error.code).toBe(code);
  expect(response.headers['x-analytics-mode']).toBeUndefined();
  expect(response.headers['content-disposition']).toBeUndefined();
  expect(commit).toHaveBeenCalledOnce();
});

it.each([false, true])('requires separate XLSX opt-in and preserves the marker with PDF also enabled: %s', async pdf => {
  vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_ESTATE_PDF', pdf ? 'true' : undefined);
  vi.stubEnv('ANALYTICS_SYNTHETIC_EXACT_ESTATE_XLSX', 'true');
  const workbook = Buffer.from('PK\x03\x04mocked-XLSX');
  const render = vi.spyOn(EstateArtifactRenderer.prototype, 'render').mockResolvedValue({
    buffer: workbook, bytes: workbook.length, sha256: 'mock', rowCount: 1,
  });
  const commit = vi.spyOn(InMemoryExactEstateAudit.prototype, 'commit');
  const client = await server();
  const report = await client.get(estates).query(filters).set('Authorization', allowed).expect(200);
  expect(!!report.body.viewToken).toBe(pdf);
  expect(typeof report.body.xlsxViewToken === 'string').toBe(true);
  const body = { format: 'xlsx', filters, version: report.body.meta.snapshotId, viewToken: report.body.xlsxViewToken };
  if (pdf) {
    await client.post(estateExportPath).set('Authorization', allowed)
      .send({ ...body, viewToken: report.body.viewToken }).expect(409);
  } else {
    await client.post(estateExportPath).set('Authorization', allowed).send({ ...body, format: 'pdf' }).expect(400);
  }
  await client.post(estateExportPath).set('Authorization', 'Bearer phase2c-allow').send(body).expect(403);
  await client.post(estateExportPath).set('Authorization', allowed).send(body).expect(200)
    .expect('X-Analytics-Mode', 'protected-synthetic-estate-xlsx')
    .expect('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .expect('Content-Disposition', /^attachment; filename="estate-overview-\d{8}\.xlsx"$/)
    .expect('Content-Length', String(workbook.length)).expect('Cache-Control', 'private, no-store')
    .expect('X-Content-Type-Options', 'nosniff');
  expect(render).toHaveBeenCalledExactlyOnceWith('xlsx', expect.objectContaining({
    meta: expect.objectContaining({ authorizedDivisionsOnly: true, divisionIds: ['div-01'] }),
  }));
  expect(commit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ format: 'xlsx', event: 'ready_for_delivery' }));
});

it('enforces ingress methods, routes, type, body size and allowed origin', async () => {
  const client = await server();
  await client.get(estateExportPath).expect(404);
  await client.post('/analytics/estates/export').expect(404);
  await client.get('/api/v1/analytics/freshness').expect(404);
  await client.post('/api/v1/analytics/divisions/export').expect(404);
  await client.post(estateExportPath).set('Content-Type', 'application/json').send('{broken').expect(400);
  await client.post(estateExportPath).send({ padding: 'p'.repeat(4096) }).expect(413);
  await client.post(estateExportPath).set('Origin', 'http://127.0.0.1:5184').send({}).expect(403);
  await client.post(estateExportPath + '?version=leak').send({}).expect(400);
});

it('honors ANALYTICS_CORS_ORIGINS when configured while defaulting to http://127.0.0.1:5186', async () => {
  vi.spyOn(EstateArtifactRenderer.prototype, 'render').mockResolvedValue({
    buffer: bytes, bytes: bytes.length, sha256: 'mock', rowCount: 1,
  });
  vi.stubEnv('ANALYTICS_CORS_ORIGINS', 'https://analytics.tealeaf.example');
  const client = await server();
  const body = await issued(client);
  await client.post(estateExportPath).set('Authorization', allowed)
    .set('Origin', 'http://127.0.0.1:5186').send(body).expect(403);
  await client.post(estateExportPath).set('Authorization', allowed)
    .set('Origin', 'https://analytics.tealeaf.example').send(body).expect(200);
});
