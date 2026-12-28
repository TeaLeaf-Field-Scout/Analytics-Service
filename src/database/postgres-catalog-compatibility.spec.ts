import { catalog } from '../../scripts/sql-compat/catalog.mjs';
import { expectedCatalogFingerprint, postgresVersionPolicy } from './postgres-version-policy.mjs';

const shape = {
  schemas: [{ nspname: 'analytics_source', owner: 'tealeaf_p5_migrator' }],
  tables: [{ relname: 'observations', owner: 'tealeaf_p5_migrator' }],
  columns: [{ attname: 'id', attnotnull: true, type: 'text' }],
  constraints: [{ contype: 'p', definition: 'PRIMARY KEY (id)' }],
  indexes: [{ indisvalid: true, indisunique: true }],
  triggers: 0,
  policies: 0,
};
const client = (rows: Record<string, unknown>[]) => ({
  query: vi.fn(async (_sql: string, _args: string[][]) => ({ rows })),
});

describe('SQL compatibility catalog snapshot, mocked', () => {
  it('keeps the common catalog query parameterized and includes constraint, index and owner checks', async () => {
    const db = client([shape]);
    const result = await catalog(db);
    expect(result.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(db.query).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('ANY($1::text[])'),
      [['analytics_identity', 'analytics_reporting', 'analytics_source']],
    );
    const sql = db.query.mock.calls[0][0];
    expect(sql).toEqual(expect.stringContaining('attnotnull'));
    expect(sql).toEqual(expect.stringContaining('pg_get_constraintdef'));
    expect(sql).toEqual(expect.stringContaining('pg_get_indexdef'));
    expect(sql).toEqual(expect.stringContaining('ORDER BY i.nspname,i.relname,i.definition'));
    expect(sql).toEqual(expect.stringContaining('pg_get_userbyid'));
  });

  it.each(([
    [], [{ ...shape, columns: null }], [{ ...shape, tables: [] }],
    [{ ...shape, constraints: [] }], [{ ...shape, indexes: undefined }],
    [{ ...shape, policies: undefined }],
  ] satisfies Record<string, unknown>[][]).map(rows => [rows] as const))('rejects incomplete catalog snapshots', async rows => {
    await expect(catalog(client(rows))).rejects.toThrow('catalog information is unavailable');
  });

  it.each([
    { schemas: [{ nspname: 'analytics_source', owner: 'unexpected' }] },
    { constraints: [{ contype: 'p', definition: 'PRIMARY KEY (other_id)' }] },
    { columns: [{ attname: 'id', attnotnull: false, type: 'text' }] },
    { indexes: [{ indisvalid: false, indisunique: true }] },
  ])('detects changes against a separately pinned synthetic fingerprint', async override => {
    const approved = (await catalog(client([shape]))).fingerprint;
    const policy = postgresVersionPolicy({
      NODE_ENV: 'test', ANALYTICS_POSTGRES_PROFILE: 'pg17-isolated',
      ANALYTICS_POSTGRES_17_VERSION_NUM: '170123',
    });
    const actual = await catalog(client([{ ...shape, ...override }]));
    expect(actual.fingerprint).not.toBe(expectedCatalogFingerprint(policy, 'a'.repeat(64), approved));
  });
});
