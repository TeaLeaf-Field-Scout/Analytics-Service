export const ANALYTICS_INGESTION_WRITER_ROLE = 'analytics_ingestion_writer' as const;

export const ALLOWED_INGESTION_SCHEMA = 'analytics_ingestion' as const;

export const ALLOWED_INGESTION_TABLES = [
  'analytics_ingestion.event_inbox',
  'analytics_ingestion.aggregate_versions',
  'analytics_ingestion.source_watermarks',
] as const;

export const ALLOWED_INGESTION_PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE'] as const;

export const FORBIDDEN_INGESTION_SCHEMAS = [
  'public',
  'analytics_identity',
  'analytics_reporting',
  'analytics_source',
] as const;

export const FORBIDDEN_INGESTION_PRIVILEGES = [
  'DELETE',
  'TRUNCATE',
  'REFERENCES',
  'TRIGGER',
  'CREATE',
  'ALL PRIVILEGES',
] as const;

export interface IngestionWriterRoleSnapshot {
  readonly roleName: string;
  readonly superuser: boolean;
  readonly createDb: boolean;
  readonly createRole: boolean;
  readonly inherit: boolean;
  readonly replication: boolean;
  readonly bypassRls: boolean;
  readonly hasSchemaCreate: boolean;
  readonly schemaGrants: readonly string[];
  readonly tableGrants: ReadonlyArray<{
    readonly table: string;
    readonly privileges: readonly string[];
  }>;
}

/**
 * Validates that the dedicated ingestion writer role holds strictly least-privilege
 * access on analytics_ingestion inbox/projection tables, with zero DDL rights and
 * zero access to Identity or unrelated schemas.
 */
export function assertIngestionWriterLeastPrivilege(
  snapshot: IngestionWriterRoleSnapshot,
): void {
  if (snapshot.roleName !== ANALYTICS_INGESTION_WRITER_ROLE) {
    throw new Error('Unexpected ingestion writer role name.');
  }
  if (
    snapshot.superuser ||
    snapshot.createDb ||
    snapshot.createRole ||
    snapshot.inherit ||
    snapshot.replication ||
    snapshot.bypassRls ||
    snapshot.hasSchemaCreate
  ) {
    throw new Error('Ingestion writer role must not hold elevated or DDL attributes.');
  }
  if (
    snapshot.schemaGrants.some((schema) => schema !== ALLOWED_INGESTION_SCHEMA)
  ) {
    throw new Error('Ingestion writer role must not have grants outside analytics_ingestion.');
  }
  const allowedTableSet = new Set<string>(ALLOWED_INGESTION_TABLES);
  const allowedPrivSet = new Set<string>(ALLOWED_INGESTION_PRIVILEGES);
  for (const grant of snapshot.tableGrants) {
    if (!allowedTableSet.has(grant.table)) {
      throw new Error(`Disallowed table grant for ingestion writer: ${grant.table}`);
    }
    for (const priv of grant.privileges) {
      if (!allowedPrivSet.has(priv.toUpperCase())) {
        throw new Error(
          `Disallowed privilege "${priv}" on ${grant.table} for ingestion writer.`,
        );
      }
    }
  }
}

/**
 * Static safety check on forward provisioning SQL for analytics_ingestion_writer.
 */
export function verifyIngestionWriterSql(sqlText: string): void {
  const requiredTokens = [
    `CREATE ROLE ${ANALYTICS_INGESTION_WRITER_ROLE}`,
    'NOSUPERUSER',
    'NOCREATEDB',
    'NOCREATEROLE',
    'NOINHERIT',
    'NOREPLICATION',
    'NOBYPASSRLS',
    `GRANT USAGE ON SCHEMA ${ALLOWED_INGESTION_SCHEMA} TO ${ANALYTICS_INGESTION_WRITER_ROLE};`,
    ...FORBIDDEN_INGESTION_SCHEMAS.map(
      (schema) => `REVOKE ALL ON SCHEMA ${schema} FROM ${ANALYTICS_INGESTION_WRITER_ROLE};`,
    ),
    ...ALLOWED_INGESTION_TABLES.map(
      (table) => `GRANT SELECT, INSERT, UPDATE ON TABLE ${table} TO ${ANALYTICS_INGESTION_WRITER_ROLE};`,
    ),
  ];
  for (const token of requiredTokens) {
    if (!sqlText.includes(token)) {
      throw new Error(`Missing required least-privilege SQL directive: ${token}`);
    }
  }
  const grantLines = sqlText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^GRANT\b/i.test(line));

  for (const line of grantLines) {
    if (/\b(DELETE|TRUNCATE|REFERENCES|TRIGGER|CREATE|SUPERUSER|ALL\b)/i.test(line)) {
      throw new Error(`Forbidden GRANT privilege detected: ${line}`);
    }
    if (FORBIDDEN_INGESTION_SCHEMAS.some((schema) => new RegExp(`\\b${schema}\\b`, 'i').test(line))) {
      throw new Error(`Forbidden schema referenced in GRANT: ${line}`);
    }
  }
}
