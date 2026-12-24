import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';
import { validatePostgresOrm } from '../../database/database.config.js';
import type { DrizzleConnection } from '../../database/drizzle.connection.js';
import type { ReportReadRequest } from '../application/analytics.repository.js';
import { DrizzleAnalyticsRepository } from './drizzle-analytics.repository.js';

const local = { kind: 'local-practice-postgres' } as const;
const snapshot = {
  id: 'publication',
  source_version: 'version',
  as_of: '2026-10-24 15:00:00+00',
  published_at: '2026-10-24 15:00:00+00',
  demo: true,
};

function setup() {
  const execute = vi.fn((statement) => ({
    rows: new PgDialect().sqlToQuery(statement).sql.includes('report_snapshots')
      ? [snapshot]
      : [],
  }));
  const readOnly = vi.fn(async (read) => {
    try {
      return await read({ execute });
    } catch {
      throw new Error('driver detail');
    }
  });
  const repository = new DrizzleAnalyticsRepository({
    readOnly,
  } as Pick<DrizzleConnection, 'readOnly'>);
  return { execute, readOnly, repository };
}

describe('Drizzle Analytics adapter', () => {
  it('binds trusted scope and dates within one report transaction', async () => {
    const { execute, readOnly, repository } = setup();
    const result = await repository.readReports({
      scope: { kind: 'authorized', estateIds: ['est-value'], divisionIds: [] },
      selection: {
        period: 'custom',
        dates: { from: '2026-10-20', to: '2026-10-21' },
      },
    });
    expect(readOnly).toHaveBeenCalledTimes(1);
    const statements = execute.mock.calls.map(([statement]) =>
      new PgDialect().sqlToQuery(statement),
    );
    expect(statements[1].sql).not.toContain('est-value');
    expect(statements[1].params).toEqual([
      ['est-value'],
      ['est-value'],
      [],
      [],
    ]);
    expect(statements[4].params).toContain('2026-10-20');
    expect(statements[4].params[1]).toEqual([]);
    expect(result.snapshot.asOf).toBe('2026-10-24T15:00:00.000Z');
    expect(result.observations).toEqual([]);
    expect(result.sources).toEqual([]);
  });

  it.each([undefined, { kind: 'authorized' }, { kind: 'fixture-only' }])(
    'refuses invalid trusted scope without a query (%j)',
    async (scope) => {
      const { repository, readOnly } = setup();
      await expect(
        repository.readReports({ scope } as ReportReadRequest),
      ).rejects.toMatchObject({ status: 403 });
      expect(readOnly).not.toHaveBeenCalled();
    },
  );

  it('retains snapshot expiry across transaction sanitization', async () => {
    const { repository } = setup();
    await expect(
      repository.readDashboard({ scope: local, version: 'expired' }),
    ).rejects.toMatchObject({ status: 409, code: 'SNAPSHOT_EXPIRED' });
  });

  it('returns a sanitized failure instead of falling back to fixtures', async () => {
    const { repository, execute } = setup();
    execute.mockImplementation(() => {
      throw new Error('synthetic driver detail');
    });
    await expect(
      repository.readReports({ scope: local }),
    ).rejects.toMatchObject({
      status: 503,
      code: 'ANALYTICS_UNAVAILABLE',
      message: 'The local Analytics database report is unavailable.',
    });
  });

  it('binds exact-dashboard pairs via parameterized unnest without Cartesian leakage', async () => {
    const matchedDivisions = [
      { id: 'div-01', name: 'Division 1', estateId: 'est-01' },
      { id: 'div-03', name: 'Division 3', estateId: 'est-02' },
    ];
    const matchedEstates = [
      { id: 'est-01', name: 'Estate 1' },
      { id: 'est-02', name: 'Estate 2' },
    ];
    const execute = vi.fn((statement) => {
      const q = new PgDialect().sqlToQuery(statement).sql;
      if (q.includes('report_snapshots')) return { rows: [snapshot] };
      if (q.includes('unnest')) return { rows: matchedDivisions };
      if (q.includes('analytics_source.estates')) return { rows: matchedEstates };
      return { rows: [] };
    });
    const readOnly = vi.fn(async (read) => read({ execute }));
    const repository = new DrizzleAnalyticsRepository({
      readOnly,
    } as Pick<DrizzleConnection, 'readOnly'>);

    const result = await repository.readReports({
      scope: {
        kind: 'exact-dashboard',
        workspaceId: 'ws-01',
        pairs: [
          { estateId: 'est-02', divisionId: 'div-03' },
          { estateId: 'est-01', divisionId: 'div-01' },
          { estateId: 'est-01', divisionId: 'div-01' },
        ],
      },
    });

    expect(readOnly).toHaveBeenCalledTimes(1);
    const statements = execute.mock.calls.map(([statement]) =>
      new PgDialect().sqlToQuery(statement),
    );
    expect(statements[1].sql).toContain('unnest(');
    expect(statements[1].sql).toContain('d.estate_id = p.estate_id AND d.id = p.division_id');
    expect(statements[1].sql).not.toContain('estate_id = ANY');
    expect(statements[1].sql).not.toContain('est-01');
    expect(statements[1].sql).not.toContain('div-03');
    expect(statements[1].params).toEqual([
      ['est-01', 'est-02'],
      ['div-01', 'div-03'],
    ]);
    expect(statements[2].params).toEqual([
      ['est-01', 'est-02'],
      ['est-01', 'est-02'],
    ]);
    expect(result.divisions).toEqual(matchedDivisions);
    expect(result.estates).toEqual(matchedEstates);
    expect(result.sources).toEqual([]);
  });

  it('supports readDashboard with exact-dashboard scope', async () => {
    const execute = vi.fn((statement) => {
      const q = new PgDialect().sqlToQuery(statement).sql;
      if (q.includes('report_snapshots')) return { rows: [snapshot] };
      if (q.includes('unnest'))
        return { rows: [{ id: 'div-01', name: 'Division 1', estateId: 'est-01' }] };
      if (q.includes('analytics_source.estates'))
        return { rows: [{ id: 'est-01', name: 'Estate 1' }] };
      return { rows: [] };
    });
    const readOnly = vi.fn(async (read) => read({ execute }));
    const repository = new DrizzleAnalyticsRepository({
      readOnly,
    } as Pick<DrizzleConnection, 'readOnly'>);

    const dashboard = await repository.readDashboard({
      scope: {
        kind: 'exact-dashboard',
        workspaceId: 'ws-01',
        pairs: [{ estateId: 'est-01', divisionId: 'div-01' }],
      },
    });
    expect(dashboard.snapshot.asOf).toBe('2026-10-24T15:00:00.000Z');
    expect(dashboard.observations).toEqual([]);
    expect(dashboard.diagnoses).toEqual([]);
  });

  it('rejects empty exact-dashboard pairs before database access', async () => {
    const { repository, readOnly } = setup();
    await expect(
      repository.readReports({
        scope: { kind: 'exact-dashboard', workspaceId: 'ws-01', pairs: [] },
      }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(readOnly).not.toHaveBeenCalled();
  });

  it.each([
    { kind: 'exact-dashboard', workspaceId: '', pairs: [{ estateId: 'est-01', divisionId: 'div-01' }] },
    { kind: 'exact-dashboard', workspaceId: 'ws-01', pairs: 'invalid' },
    { kind: 'exact-dashboard', workspaceId: 'ws-01', pairs: [null] },
    { kind: 'exact-dashboard', workspaceId: 'ws-01', pairs: [{ estateId: '', divisionId: 'div-01' }] },
    { kind: 'exact-dashboard', workspaceId: 'ws-01', pairs: [{ estateId: 'est-01', divisionId: '' }] },
  ])('fails closed before database access on malformed exact-dashboard scope (%j)', async (scope) => {
    const { repository, readOnly } = setup();
    await expect(
      repository.readReports({ scope } as unknown as ReportReadRequest),
    ).rejects.toMatchObject({ status: 503, code: 'ANALYTICS_UNAVAILABLE' });
    expect(readOnly).not.toHaveBeenCalled();
  });

  it.each([
    ['missing pair division', [], []],
    [
      'mismatched parent estate',
      [{ id: 'div-01', name: 'Division 1', estateId: 'est-99' }],
      [{ id: 'est-99', name: 'Estate 99' }],
    ],
    [
      'duplicate division ID across estates',
      [
        { id: 'div-01', name: 'Division 1A', estateId: 'est-01' },
        { id: 'div-01', name: 'Division 1B', estateId: 'est-02' },
      ],
      [
        { id: 'est-01', name: 'Estate 1' },
        { id: 'est-02', name: 'Estate 2' },
      ],
    ],
  ])('fails closed with 503 before loading report facts on %s', async (_label, divisions, estates) => {
    const execute = vi.fn((statement) => {
      const q = new PgDialect().sqlToQuery(statement).sql;
      if (q.includes('report_snapshots')) return { rows: [snapshot] };
      if (q.includes('unnest')) return { rows: divisions };
      if (q.includes('analytics_source.estates')) return { rows: estates };
      return { rows: [] };
    });
    const readOnly = vi.fn(async (read) => read({ execute }));
    const repository = new DrizzleAnalyticsRepository({
      readOnly,
    } as Pick<DrizzleConnection, 'readOnly'>);

    await expect(
      repository.readReports({
        scope: {
          kind: 'exact-dashboard',
          workspaceId: 'ws-01',
          pairs: [{ estateId: 'est-01', divisionId: 'div-01' }],
        },
      }),
    ).rejects.toMatchObject({ status: 503, code: 'ANALYTICS_UNAVAILABLE' });
    const queriedSql = execute.mock.calls.map(
      ([statement]) => new PgDialect().sqlToQuery(statement).sql,
    );
    expect(queriedSql.some((q) => q.includes('analytics_source.observations'))).toBe(false);
    expect(queriedSql.some((q) => q.includes('analytics_source.diagnoses'))).toBe(false);
  });

  it('maps Case records and Diagnosis caseId/invalidatedAt from SQL rows', async () => {
    const execute = vi.fn((statement) => {
      const q = new PgDialect().sqlToQuery(statement).sql;
      if (q.includes('report_snapshots')) return { rows: [snapshot] };
      if (q.includes('analytics_source.divisions'))
        return { rows: [{ id: 'div-01', name: 'Division 1', estateId: 'est-01' }] };
      if (q.includes('analytics_source.estates'))
        return { rows: [{ id: 'est-01', name: 'Estate 1' }] };
      if (q.includes('analytics_source.observations'))
        return { rows: [] };
      if (q.includes('analytics_source.expert_referrals'))
        return {
          rows: [
            {
              id: 'ref-01',
              observationId: 'obs-01',
              referred_at: '2026-10-20 06:00:00+00',
              caseId: 'case-01',
              caseLinkedAt: '2026-10-20 08:00:00+00',
              caseStatus: 'diagnosed',
              awaitingDiagnosis: false,
            },
            {
              id: 'ref-02',
              observationId: 'obs-02',
              referred_at: '2026-10-21 06:00:00+00',
              caseId: null,
              caseLinkedAt: null,
              caseStatus: null,
              awaitingDiagnosis: null,
            },
          ],
        };
      if (q.includes('analytics_source.diagnoses'))
        return {
          rows: [
            {
              id: 'diag-01',
              referralId: 'ref-01',
              caseId: 'case-01',
              diseaseId: 'disease-01',
              recorded_at: '2026-10-21 08:00:00+00',
              confirmed_at: '2026-10-22 09:00:00+00',
              invalidated_at: null,
            },
            {
              id: 'diag-02',
              referralId: 'ref-01',
              caseId: 'case-01',
              diseaseId: 'disease-02',
              recorded_at: '2026-10-21 08:00:00+00',
              confirmed_at: '2026-10-22 10:00:00+00',
              invalidated_at: '2026-10-25 10:00:00+00',
            },
          ],
        };
      return { rows: [] };
    });
    const readOnly = vi.fn(async (read) => read({ execute }));
    const repository = new DrizzleAnalyticsRepository({
      readOnly,
    } as Pick<DrizzleConnection, 'readOnly'>);

    const result = await repository.readReports({ scope: local });
    expect(result.cases).toEqual([
      {
        id: 'case-01',
        referralId: 'ref-01',
        linkedAt: '2026-10-20T08:00:00.000Z',
        status: 'diagnosed',
      },
    ]);
    expect(result.referrals).toHaveLength(2);
    expect(result.diagnoses).toEqual([
      {
        id: 'diag-01',
        referralId: 'ref-01',
        caseId: 'case-01',
        diseaseId: 'disease-01',
        recordedOn: '2026-10-21',
        confirmedAt: '2026-10-22T09:00:00.000Z',
        confirmedOn: '2026-10-22',
        invalidatedAt: null,
        status: 'confirmed',
      },
      {
        id: 'diag-02',
        referralId: 'ref-01',
        caseId: 'case-01',
        diseaseId: 'disease-02',
        recordedOn: '2026-10-21',
        confirmedAt: '2026-10-22T10:00:00.000Z',
        confirmedOn: '2026-10-22',
        invalidatedAt: '2026-10-25T10:00:00.000Z',
        status: 'confirmed',
      },
    ]);
    const diagSql = execute.mock.calls
      .map(([statement]) => new PgDialect().sqlToQuery(statement).sql)
      .find((q) => q.includes('FROM analytics_source.diagnoses d'));
    expect(diagSql).toContain('d.case_id AS "caseId"');
    expect(diagSql).toContain('d.invalidated_at');
    expect(diagSql).toContain('d.invalidated_at IS NULL OR d.invalidated_at >');
  });

  it('sanitizes invalid database case status to 503', async () => {
    const execute = vi.fn((statement) => {
      const q = new PgDialect().sqlToQuery(statement).sql;
      if (q.includes('report_snapshots')) return { rows: [snapshot] };
      if (q.includes('analytics_source.divisions'))
        return { rows: [{ id: 'div-01', name: 'Division 1', estateId: 'est-01' }] };
      if (q.includes('analytics_source.estates'))
        return { rows: [{ id: 'est-01', name: 'Estate 1' }] };
      if (q.includes('analytics_source.observations'))
        return { rows: [] };
      if (q.includes('analytics_source.expert_referrals'))
        return {
          rows: [
            {
              id: 'ref-01',
              observationId: 'obs-01',
              referred_at: '2026-10-20 06:00:00+00',
              caseId: 'case-01',
              caseLinkedAt: '2026-10-20 08:00:00+00',
              caseStatus: 'unknown_status',
              awaitingDiagnosis: false,
            },
          ],
        };
      return { rows: [] };
    });
    const readOnly = vi.fn(async (read) => read({ execute }));
    const repository = new DrizzleAnalyticsRepository({
      readOnly,
    } as Pick<DrizzleConnection, 'readOnly'>);

    await expect(repository.readReports({ scope: local })).rejects.toMatchObject({
      status: 503,
      code: 'ANALYTICS_UNAVAILABLE',
    });
  });
});

describe('PostgreSQL ORM selection', () => {
  const enabled = {
    NODE_ENV: 'development',
    ANALYTICS_DATA_SOURCE: 'postgres',
    ANALYTICS_DB_ENABLED: 'true',
  };
  it('accepts implicit and explicit Drizzle in PostgreSQL mode', () => {
    expect(() => validatePostgresOrm({})).not.toThrow();
    expect(() => validatePostgresOrm(enabled)).not.toThrow();
    expect(() =>
      validatePostgresOrm({ ...enabled, ANALYTICS_POSTGRES_ORM: 'drizzle' }),
    ).not.toThrow();
  });

  it.each([
    { ANALYTICS_POSTGRES_ORM: 'typeorm' },
    { ANALYTICS_POSTGRES_ORM: 'typo' },
    { ANALYTICS_DATA_SOURCE: 'fixture' },
    { ANALYTICS_DB_ENABLED: 'false' },
    { NODE_ENV: 'production' },
  ])('rejects ambiguous or disallowed selection (%j)', (override) => {
    expect(() =>
      validatePostgresOrm({
        ...enabled,
        ANALYTICS_POSTGRES_ORM: 'drizzle',
        ...override,
      }),
    ).toThrow('ANALYTICS_POSTGRES_ORM requires');
  });
});
