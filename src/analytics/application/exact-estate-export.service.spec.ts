import { createHash } from 'node:crypto';
import {
  EffectiveDashboardRepository, PracticeDashboardEvidence,
} from '../infrastructure/effective-dashboard.repository.js';
import { issueEstateProof, validateEstateProof } from '../infrastructure/estate-view-proof.js';
import { FixtureAnalyticsRepository } from '../infrastructure/fixture-analytics.repository.js';
import { InMemoryExactEstateAudit } from '../infrastructure/synthetic-estate-export.js';
import type { ReportDataset } from './analytics.repository.js';
import type { EstateDataset } from './estate-export-contract.js';
import type { ExportFormat } from './estate-export.js';
import type { ExactDashboardRepository } from './exact-dashboard.service.js';
import { ESTATE_EXPORT_PERMISSION, REPORT_READ_PERMISSION } from './exact-pair-authorization.js';
import { ExactEstateReportProjection, ExactEstateReportService } from './exact-estate-report.service.js';
import { ExactEstateExportService } from './exact-estate-export.service.js';

const pair = { estateId: 'est-01', divisionId: 'div-01' };
const other = { estateId: 'est-02', divisionId: 'div-03' };
const principal = {
  kind: 'synthetic-session',
  actorId: 'first', sessionId: 'session-first', workspaceId: 'synthetic-workspace-one',
  revision: 'one', expiresAt: Number.MAX_SAFE_INTEGER, revoked: false,
  permissions: [REPORT_READ_PERMISSION, ESTATE_EXPORT_PERMISSION],
  syntheticReportEnabled: true, syntheticExportEnabled: true, pairs: [pair],
};
const second = {
  ...principal, actorId: 'second', sessionId: 'session-second',
  workspaceId: 'synthetic-workspace-two', pairs: [other],
};
const request = { format: 'pdf' as const, filters: { period: '90' } };
const fixtures = new FixtureAnalyticsRepository();

function setup(
  repository: ExactDashboardRepository = new EffectiveDashboardRepository(fixtures, new PracticeDashboardEvidence()),
  decision?: ConstructorParameters<typeof InMemoryExactEstateAudit>[0],
  bridge = false,
  formats: readonly ExportFormat[] = ['pdf'],
) {
  const read = vi.spyOn(repository, 'readReports');
  const state: { authority: unknown } = { authority: principal };
  const evaluate = vi.fn(async (_credential?: string, _stage?: 'read' | 'release') => state.authority);
  const audit = new InMemoryExactEstateAudit(decision);
  const commit = vi.spyOn(audit, 'commit');
  const buffer = bridge ? new TextEncoder().encode('%PDF-mocked') : Uint8Array.from([1, 2, 3]);
  const render = vi.fn(async (_format: ExportFormat, dataset: EstateDataset) => ({
    buffer, bytes: buffer.length, rowCount: dataset.rows.length, sha256: 'ignored',
  }));
  const key = Buffer.alloc(32, 3);
  const projection = new ExactEstateReportProjection(repository);
  const service = new ExactEstateExportService(repository, { evaluate }, {
    issue: binding => issueEstateProof(key, binding),
    validate: (proof, binding) => validateEstateProof(key, proof, binding),
    render,
    commit: record => audit.commit(record),
  }, () => true, bridge ? projection : undefined, () => formats);
  const reports = new ExactEstateReportService(repository, { evaluate }, projection, bridge ? service : undefined);
  const proof = async (input = request, credential?: string) => ({
    ...input, ...await service.issue(input, credential),
  });
  return { read, state, evaluate, audit, commit, render, buffer, service, proof, reports };
}

beforeEach(() => { vi.stubEnv('NODE_ENV', 'test'); });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('Protected PDF for a displayed Estate view', () => {
  const filters = { estateId: pair.estateId, divisionId: pair.divisionId, period: '30', sort: 'verified', direction: 'desc' };

  it('audits the exact displayed view, partial scope, snapshot and session before delivery', async () => {
    const h = setup(undefined, undefined, true);
    const view = await h.reports.read(filters);
    const result = await h.service.export({ format: 'pdf', filters, viewToken: view.viewToken, version: view.meta.snapshotId });
    expect(result?.headers['Content-Type']).toBe('application/pdf');
    expect(h.render).toHaveBeenCalledWith('pdf', expect.objectContaining({
      totals: expect.objectContaining({ totalObservations: view.totals.totalObservations }),
      meta: expect.objectContaining({ authorizedDivisionsOnly: true, snapshotId: view.meta.snapshotId,
        asOf: view.meta.asOf, freshnessAt: null, estateIds: ['est-01'], divisionIds: ['div-01'] }),
    }));
    expect(h.audit.records()).toMatchObject([{
      event: 'ready_for_delivery', exactPairs: [pair], snapshotId: view.meta.snapshotId,
      view: { sessionId: principal.sessionId, report: 'estates', filters },
    }]);
  });

  it('binds separate PDF and XLSX proofs and shares the concurrency slots and synthetic audit', async () => {
    const h = setup(undefined, undefined, true, ['pdf', 'xlsx']);
    const view = await h.reports.read(filters);
    const pdf = { format: 'pdf', filters, viewToken: view.viewToken, version: view.meta.snapshotId };
    const xlsx = { ...pdf, format: 'xlsx', viewToken: view.xlsxViewToken };
    expect(view.xlsxViewToken).toBeTruthy();
    expect(view.xlsxViewToken).not.toBe(view.viewToken);
    await expect(h.service.export({ ...xlsx, viewToken: view.viewToken })).rejects.toMatchObject({ status: 409 });
    const pending: (() => void)[] = [];
    h.render.mockImplementation((format, dataset) => new Promise(resolve => {
      const buffer = new TextEncoder().encode(format === 'pdf' ? '%PDF-mock' : 'PK\x03\x04mock');
      pending.push(() => resolve({ buffer, bytes: buffer.length, rowCount: dataset.rows.length, sha256: 'mock' }));
    }));
    const both = Promise.all([h.service.export(pdf), h.service.export(xlsx)]);
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    try { await expect(h.service.export(pdf)).rejects.toMatchObject({ code: 'EXPORT_BUSY' }); }
    finally { pending.forEach(release => release()); }
    await both;
    expect(h.audit.records().map(record => record.format).sort()).toEqual(['pdf', 'xlsx']);
    await expect(h.service.export({ ...pdf, viewToken: view.xlsxViewToken })).rejects.toMatchObject({ status: 409 });
  });

  it('withholds proof for read-only, filtered search and empty populations', async () => {
    const h = setup(undefined, undefined, true);
    expect((await h.reports.read({ ...filters, query: 'div-01' })).viewToken).toBeUndefined();
    expect((await h.reports.read({ ...filters, period: 'custom', from: '2026-09-01', to: '2026-09-01' })).viewToken).toBeUndefined();
    h.state.authority = { ...principal, permissions: [REPORT_READ_PERMISSION] };
    expect((await h.reports.read(filters)).viewToken).toBeUndefined();
    expect(h.render).not.toHaveBeenCalled();
    expect(h.commit).not.toHaveBeenCalled();
  });

  it('rejects the report if read scope is lost during the optional proof check', async () => {
    const h = setup(undefined, undefined, true);
    h.evaluate.mockResolvedValueOnce(principal).mockResolvedValueOnce(principal)
      .mockResolvedValueOnce({ ...principal, permissions: [ESTATE_EXPORT_PERMISSION] });
    await expect(h.reports.read(filters)).rejects.toMatchObject({ status: 403 });
    expect(h.render).not.toHaveBeenCalled();
    expect(h.commit).not.toHaveBeenCalled();
  });

  it('withholds audit and delivery if the PDF renderer returns unexpected bytes', async () => {
    const h = setup(undefined, undefined, true);
    const view = await h.reports.read(filters);
    h.render.mockResolvedValueOnce({ buffer: Uint8Array.from([1]), bytes: 1, rowCount: 1, sha256: 'mock' });
    await expect(h.service.export({ format: 'pdf', filters, viewToken: view.viewToken, version: view.meta.snapshotId }))
      .rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(h.commit).not.toHaveBeenCalled();
  });

  it('rejects a changed projection under the same source version or cutoff', async () => {
    const h = setup(undefined, undefined, true);
    const view = await h.reports.read(filters);
    const source: ReportDataset = await h.read.mock.results[0].value;
    h.read.mockResolvedValue({ ...source, estates: source.estates.map(item => ({ ...item, name: 'Changed projected data' })) });
    await expect(h.service.export({ format: 'pdf', filters, viewToken: view.viewToken, version: view.meta.snapshotId }))
      .rejects.toMatchObject({ status: 409 });
    expect(h.render).not.toHaveBeenCalled();
    expect(h.commit).not.toHaveBeenCalled();
  });
});

describe('Internal Estate export authority and protected snapshot', () => {
  it.each([
    ['report only', { ...principal, permissions: [REPORT_READ_PERMISSION] }, 403],
    ['export only', { ...principal, permissions: [ESTATE_EXPORT_PERMISSION] }, 403],
    ['neither permission', { ...principal, permissions: [] }, 403],
    ['missing permissions', { ...principal, permissions: undefined }, 503],
    ['disabled export permission', { ...principal, syntheticExportEnabled: false }, 403],
    ['disabled report permission', { ...principal, syntheticReportEnabled: false }, 403],
    ['invalid session', { kind: 'invalid-session' }, 401],
    ['expired session', { ...principal, expiresAt: 0 }, 401],
    ['revoked session', { ...principal, revoked: true }, 401],
    ['malformed authority', [], 503],
    ['role only', { ...principal, role: 'Administrator', permissions: [] }, 403],
    ['empty grants', { ...principal, pairs: [] }, 403],
    ['omitted Division grant', { ...principal, pairs: [{ estateId: pair.estateId }] }, 503],
    ['unknown Division grant', { ...principal, pairs: [{ ...pair, divisionId: 'unknown' }] }, 503],
    ['wildcard grants', { ...principal, pairs: [{ estateId: '*', divisionId: '*' }] }, 503],
  ] as const)('rejects %s before reading', async (_label, result, status) => {
    const h = setup();
    h.state.authority = result;
    await expect(h.proof()).rejects.toMatchObject({ status });
    expect(h.read).not.toHaveBeenCalled();
    expect(h.render).not.toHaveBeenCalled();
    expect(h.commit).not.toHaveBeenCalled();
  });

  it('rejects unavailable authority and caller-supplied permissions or scope', async () => {
    const h = setup();
    h.evaluate.mockRejectedValueOnce(new Error('internal details'));
    await expect(h.proof()).rejects.toMatchObject({ code: 'ANALYTICS_UNAVAILABLE' });
    for (const extra of [{ permissions: principal.permissions }, { pairs: [other] }, { role: 'Administrator' }]) {
      await expect(h.service.issue({ ...request, ...extra })).rejects.toMatchObject({ status: 400 });
    }
    expect(h.read).not.toHaveBeenCalled();
  });

  it('rejects ambiguous Division identity even across Estates', async () => {
    const repo: ExactDashboardRepository = {
      readReports: input => fixtures.readReports(input),
      exactPairCatalogue: () => ({
        estates: [{ id: pair.estateId }, { id: other.estateId }],
        divisions: [{ id: pair.divisionId, estateId: pair.estateId }, { id: pair.divisionId, estateId: other.estateId }],
      }),
    };
    const h = setup(repo);
    await expect(h.proof()).rejects.toMatchObject({ status: 503 });
    expect(h.read).not.toHaveBeenCalled();
  });

  it.each([
    ['unauthorized Estate', { estateId: other.estateId }],
    ['unauthorized Division', { divisionId: 'div-02' }],
    ['cross-pair filter', { estateId: pair.estateId, divisionId: other.divisionId }],
  ] as const)('rejects an %s before reading', async (_label, filters) => {
    const h = setup();
    if ('estateId' in filters && 'divisionId' in filters) h.state.authority = { ...principal, pairs: [pair, other] };
    await expect(h.service.issue({ format: 'pdf', filters })).rejects.toMatchObject({ status: 403 });
    expect(h.read).not.toHaveBeenCalled();
  });

  it('delivers only authorized rows, totals and Division metadata when an Estate is partially granted', async () => {
    const h = setup();
    const full = setup();
    full.state.authority = { ...principal, pairs: [pair, { ...pair, divisionId: 'div-02' }, other] };
    await full.service.export(await full.proof());
    const input = { ...request, filters: { ...request.filters, estateId: pair.estateId } };
    const proof = await h.proof(input);
    const response = await h.service.export(proof);
    const data = h.render.mock.calls[0][1];
    expect(data.rows.map(row => row.id)).toEqual([pair.estateId]);
    expect(data.totals.totalObservations).toBeGreaterThan(0);
    expect(data.totals.totalObservations).toBe(data.rows[0].totalObservations);
    expect(data.totals.totalObservations).toBeLessThan(full.render.mock.calls[0][1].totals.totalObservations);
    expect(data.meta).toMatchObject({
      estateIds: [pair.estateId], divisionIds: [pair.divisionId], freshnessAt: null, snapshotId: proof.version,
    });
    expect(data.meta.filters).toContain('Authorized Division scope only');
    expect(JSON.stringify(data)).not.toMatch(/div-02|div-03|est-02|suspectedByDisease|obs-01/);
    expect(response?.bytes).toEqual(h.buffer);
    expect(response?.headers).toMatchObject({
      'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff', 'Content-Length': '3',
    });
    expect(response?.headers['Content-Disposition']).toMatch(/^attachment; filename="estate-overview-\d{8}\.pdf"$/);
  });

  it('retains explicit pairs in audit and only the public audit fields', async () => {
    const h = setup();
    h.state.authority = { ...principal, pairs: [pair, other] };
    const input = await h.proof();
    const response = await h.service.export(input);
    const records = h.audit.records();
    expect(response?.headers['x-correlation-id']).toBe(records[0].correlationId);
    expect(h.commit).toHaveBeenCalledOnce();
    expect(records).toEqual([{
      actorId: principal.actorId, workspaceId: principal.workspaceId, exactPairs: [pair, other],
      format: 'pdf', snapshotId: input.version, generatedAt: expect.any(String),
      correlationId: expect.any(String), rowCount: 2, artifactBytes: 3,
      artifactSha256: createHash('sha256').update(h.buffer).digest('hex'), event: 'ready_for_delivery',
    }]);
    expect(JSON.stringify(records)).not.toContain(input.viewToken);
  });

  it.each([
    ['other actor', { ...principal, actorId: 'unexpected' }],
    ['other session', { ...principal, sessionId: 'unexpected' }],
    ['other workspace with the same pair', { ...principal, workspaceId: second.workspaceId, pairs: [other] }],
  ] as const)('rejects the proof for an %s', async (label, changed) => {
    const h = setup();
    if (label.includes('workspace')) h.state.authority = { ...principal, pairs: [other] };
    const input = await h.proof();
    h.state.authority = changed;
    await expect(h.service.export(input)).rejects.toMatchObject({ code: 'SNAPSHOT_EXPIRED' });
    expect(h.render).not.toHaveBeenCalled();
  });

  it('rejects changed format, filters, report type, and snapshot version', async () => {
    const h = setup();
    const input = await h.proof();
    for (const altered of [
      { ...input, format: 'xlsx' },
      { ...input, filters: { ...input.filters, estateId: pair.estateId } },
      { ...input, version: 'other-version' },
      { ...input, viewToken: issueEstateProof(Buffer.alloc(32, 3), 'unrelated-report') },
    ]) {
      await expect(h.service.export(altered)).rejects.toMatchObject({ code: 'SNAPSHOT_EXPIRED' });
    }
    expect(h.render).not.toHaveBeenCalled();
  });

  it('rejects malformed, expired and revoked proof uses', async () => {
    const h = setup();
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const input = await h.proof();
    await expect(h.service.export({ ...input, viewToken: 'malformed' })).rejects.toMatchObject({ status: 400 });
    clock.mockReturnValue(now + 121_000);
    await expect(h.service.export(input)).rejects.toMatchObject({ code: 'SNAPSHOT_EXPIRED' });
    h.state.authority = { ...principal, revoked: true };
    await expect(h.service.export(input)).rejects.toMatchObject({ status: 401 });
    expect(h.render).not.toHaveBeenCalled();
  });

  it('keeps pending corrections outside export data while applied corrections change the filtered count once', async () => {
    const source = new PracticeDashboardEvidence();
    const pending = {
      original: source.original.bind(source),
      applications: (original: ReturnType<PracticeDashboardEvidence['original']>) =>
        source.applications(original).map(delivery => ({
          ...delivery, evidence: { ...delivery.evidence, appliedAt: '2026-10-25T14:00:00Z' },
        })),
    };
    const fixtureWithPendingReview: ExactDashboardRepository = {
      exactPairCatalogue: workspace => fixtures.exactPairCatalogue(workspace),
      async readReports(query) {
        const report = await fixtures.readReports(query);
        return {
          ...report,
          reviewHistory: report.reviewHistory.map(review => review.observationId === 'obs-01'
            ? { ...review, correctionApprovalPending: true } : review),
        };
      },
    };
    const baseline = setup(new FixtureAnalyticsRepository());
    const unapplied = setup(new EffectiveDashboardRepository(fixtureWithPendingReview, pending));
    const applied = setup(new EffectiveDashboardRepository(new FixtureAnalyticsRepository(), source));
    const input = { ...request, filters: { ...request.filters, diseaseId: 'disease-01' } };
    for (const h of [baseline, unapplied, applied]) {
      await h.service.export(await h.proof());
      await h.service.export(await h.proof(input));
    }
    const count = (h: ReturnType<typeof setup>, i: number) => h.render.mock.calls[i][1].totals.totalObservations;
    expect(count(unapplied, 0)).toBe(count(baseline, 0));
    expect(count(applied, 0)).toBe(count(baseline, 0));
    expect(count(unapplied, 1)).toBe(count(baseline, 1));
    expect(count(applied, 1)).toBe(count(baseline, 1) + 1);
  });
});

describe('Internal Estate export delivery and audit', () => {
  it('denies revocation during the report read before commit', async () => {
    const repo = new EffectiveDashboardRepository(fixtures, new PracticeDashboardEvidence());
    const realRead = repo.readReports.bind(repo);
    const h = setup(repo);
    const input = await h.proof();
    h.read.mockImplementationOnce(async query => {
      const dataset = await realRead(query);
      h.state.authority = { ...principal, revoked: true };
      return dataset;
    });
    await expect(h.service.export(input)).rejects.toMatchObject({ status: 401 });
    expect(h.commit).not.toHaveBeenCalled();
  });

  it.each(['revoked', 'changed pairs'] as const)('denies %s while rendering before commit', async change => {
    const h = setup();
    const input = await h.proof();
    h.render.mockImplementationOnce(async (_format, data) => {
      h.state.authority = change === 'revoked' ? { ...principal, revoked: true } : { ...principal, pairs: [other] };
      return { buffer: h.buffer, bytes: h.buffer.length, rowCount: data.rows.length, sha256: '' };
    });
    await expect(h.service.export(input)).rejects.toMatchObject({ status: change === 'revoked' ? 401 : 403 });
    expect(h.commit).not.toHaveBeenCalled();
  });

  it.each(['unavailable', 'failed', 'uncertain'] as const)('denies delivery on %s audit without retry', async outcome => {
    const h = setup(undefined, () => outcome);
    await expect(h.service.export(await h.proof())).rejects.toMatchObject({
      code: outcome === 'uncertain' ? 'AUDIT_COMMIT_UNCERTAIN' : 'AUDIT_UNAVAILABLE',
    });
    expect(h.commit).toHaveBeenCalledOnce();
    expect(h.audit.records()).toEqual([]);
  });

  it.each(['revoked during commit', 'changed after commit', 'provider unavailable'] as const)(
    'keeps committed evidence and denies delivery when %s', async change => {
      const h = setup(undefined, () => {
        if (change === 'revoked during commit') h.state.authority = { ...principal, revoked: true };
        return 'committed';
      });
      const input = await h.proof();
      h.evaluate.mockImplementation(async (_credential, stage) => {
        if (stage === 'release' && h.audit.records().length) {
          if (change === 'provider unavailable') throw new Error('internal details');
          if (change === 'changed after commit') return { ...principal, revision: 'two' };
        }
        return h.state.authority;
      });
      const status = { 'revoked during commit': 401, 'changed after commit': 403, 'provider unavailable': 503 }[change];
      await expect(h.service.export(input)).rejects.toMatchObject({ status });
      expect(h.audit.records()).toEqual([expect.objectContaining({ event: 'ready_for_delivery' })]);
    },
  );

  it('checks the audit commit before returning owned bytes', async () => {
    const h = setup();
    const input = await h.proof();
    h.evaluate.mockImplementation(async (_credential, stage) => {
      if (stage === 'release' && h.commit.mock.calls.length > 0) {
        expect(h.audit.records()).toHaveLength(1);
        h.buffer.fill(9);
      }
      return principal;
    });
    const response = await h.service.export(input);
    expect(response?.bytes).toEqual(Uint8Array.from([1, 2, 3]));
  });

  it('drops cancelled or oversized output before commit', async () => {
    const h = setup();
    const input = await h.proof();
    let cancelled = false;
    h.render.mockImplementationOnce(async (_format, data) => {
      cancelled = true;
      return { buffer: h.buffer, bytes: h.buffer.length, rowCount: data.rows.length, sha256: '' };
    });
    expect(await h.service.export(input, undefined, () => cancelled)).toBeUndefined();
    const oversized = new Uint8Array(2 * 1024 * 1024 + 1);
    h.render.mockImplementationOnce(async (_format, data) => ({
      buffer: oversized, bytes: oversized.length, rowCount: data.rows.length, sha256: '',
    }));
    await expect(h.service.export(input)).rejects.toMatchObject({ code: 'EXPORT_LIMIT_EXCEEDED' });
    expect(h.commit).not.toHaveBeenCalled();
  });


  it('enforces the existing per-actor rate limit', async () => {
    const h = setup();
    const input = await h.proof();
    for (let attempt = 0; attempt < 4; attempt++) {
      expect(await h.service.export(input)).toBeDefined();
    }
    await expect(h.service.export(input)).rejects.toMatchObject({ code: 'EXPORT_RATE_LIMITED' });
    expect(h.audit.records()).toHaveLength(4);
  });

  it('denies an artifact when its proof expires during audit and retains evidence', async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const h = setup(undefined, () => {
      clock.mockReturnValue(now + 121_000);
      return 'committed';
    });
    const input = await h.proof();
    await expect(h.service.export(input)).rejects.toMatchObject({ code: 'SNAPSHOT_EXPIRED' });
    expect(h.audit.records()).toHaveLength(1);
  });

  it('isolates two concurrent workspaces and refuses a third export until a slot frees', async () => {
    const h = setup();
    h.evaluate.mockImplementation(async credential => credential === 'second' ? second : principal);
    const one = await h.proof();
    const two = await h.proof(request, 'second');
    const callbacks: (() => void)[] = [];
    let entered!: () => void;
    const bothRendering = new Promise<void>(resolve => { entered = resolve; });
    h.render.mockImplementation(async (_format, data) => {
      await new Promise<void>(resolve => {
        callbacks.push(resolve);
        if (callbacks.length === 2) entered();
      });
      return { buffer: h.buffer, bytes: h.buffer.length, rowCount: data.rows.length, sha256: '' };
    });
    const firstDelivery = h.service.export(one);
    const secondDelivery = h.service.export(two, 'second');
    await Promise.race([
      bothRendering,
      firstDelivery.then(() => { throw new Error('First delivery released early'); }),
      secondDelivery.then(() => { throw new Error('Second delivery released early'); }),
    ]);
    try {
      await expect(h.service.export(one)).rejects.toMatchObject({ code: 'EXPORT_BUSY' });
    } finally {
      for (const release of callbacks) release();
      await Promise.all([firstDelivery, secondDelivery]);
    }
    expect(h.audit.records()).toEqual(expect.arrayContaining([
      expect.objectContaining({ actorId: principal.actorId, workspaceId: principal.workspaceId, exactPairs: [pair] }),
      expect.objectContaining({ actorId: second.actorId, workspaceId: second.workspaceId, exactPairs: [other] }),
    ]));
  });
});
