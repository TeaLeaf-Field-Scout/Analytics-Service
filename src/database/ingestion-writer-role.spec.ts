import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ALLOWED_INGESTION_TABLES,
  ANALYTICS_INGESTION_WRITER_ROLE,
  assertIngestionWriterLeastPrivilege,
  verifyIngestionWriterSql,
  type IngestionWriterRoleSnapshot,
} from './ingestion-writer-role.js';

function validSnapshot(): IngestionWriterRoleSnapshot {
  return {
    roleName: ANALYTICS_INGESTION_WRITER_ROLE,
    superuser: false,
    createDb: false,
    createRole: false,
    inherit: false,
    replication: false,
    bypassRls: false,
    hasSchemaCreate: false,
    schemaGrants: ['analytics_ingestion'],
    tableGrants: ALLOWED_INGESTION_TABLES.map((table) => ({
      table,
      privileges: ['SELECT', 'INSERT', 'UPDATE'],
    })),
  };
}

describe('analytics_ingestion_writer least-privilege role', () => {
  it('validates the forward 004-analytics-ingestion-writer-role.sql provisioning script', () => {
    const sqlPath = new URL(
      '../../scripts/sql-compat/004-analytics-ingestion-writer-role.sql',
      import.meta.url,
    );
    const sqlText = readFileSync(sqlPath, 'utf8');
    expect(() => verifyIngestionWriterSql(sqlText)).not.toThrow();
  });

  it('accepts a strictly scoped least-privilege role snapshot', () => {
    expect(() => assertIngestionWriterLeastPrivilege(validSnapshot())).not.toThrow();
  });

  it('rejects elevated role attributes and DDL privileges', () => {
    expect(() =>
      assertIngestionWriterLeastPrivilege({ ...validSnapshot(), superuser: true }),
    ).toThrow(/elevated or DDL/i);
    expect(() =>
      assertIngestionWriterLeastPrivilege({ ...validSnapshot(), createDb: true }),
    ).toThrow(/elevated or DDL/i);
    expect(() =>
      assertIngestionWriterLeastPrivilege({ ...validSnapshot(), hasSchemaCreate: true }),
    ).toThrow(/elevated or DDL/i);
    expect(() =>
      assertIngestionWriterLeastPrivilege({ ...validSnapshot(), bypassRls: true }),
    ).toThrow(/elevated or DDL/i);
  });

  it('rejects access to Identity or unrelated schemas and tables', () => {
    expect(() =>
      assertIngestionWriterLeastPrivilege({
        ...validSnapshot(),
        schemaGrants: ['analytics_ingestion', 'analytics_identity'],
      }),
    ).toThrow(/outside analytics_ingestion/i);

    expect(() =>
      assertIngestionWriterLeastPrivilege({
        ...validSnapshot(),
        tableGrants: [
          ...validSnapshot().tableGrants,
          { table: 'analytics_identity.users', privileges: ['SELECT'] },
        ],
      }),
    ).toThrow(/Disallowed table grant/i);
  });

  it('rejects DELETE, TRUNCATE, and CREATE table privileges', () => {
    for (const forbidden of ['DELETE', 'TRUNCATE', 'CREATE']) {
      expect(() =>
        assertIngestionWriterLeastPrivilege({
          ...validSnapshot(),
          tableGrants: [
            { table: 'analytics_ingestion.event_inbox', privileges: ['SELECT', forbidden] },
          ],
        }),
      ).toThrow(/Disallowed privilege/i);
    }
  });

  it('rejects unsafe SQL GRANT statements', () => {
    const sqlPath = new URL(
      '../../scripts/sql-compat/004-analytics-ingestion-writer-role.sql',
      import.meta.url,
    );
    const validSql = readFileSync(sqlPath, 'utf8');
    expect(() =>
      verifyIngestionWriterSql(`${validSql}\nGRANT DELETE ON TABLE analytics_ingestion.event_inbox TO analytics_ingestion_writer;`),
    ).toThrow(/Forbidden GRANT privilege/i);
    expect(() =>
      verifyIngestionWriterSql(`${validSql}\nGRANT SELECT ON TABLE analytics_identity.users TO analytics_ingestion_writer;`),
    ).toThrow(/Forbidden schema/i);
  });
});
