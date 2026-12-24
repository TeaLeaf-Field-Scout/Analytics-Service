import { readFileSync } from 'node:fs';
import pg from 'pg';
import {
  practiceTables,
  tablePath,
} from '../../dist/database/schema/practice-schema-v1.js';
import {
  buildPracticeSeed,
  SeedError,
} from '../../dist/database/seed/practice-seed-data.js';
import {
  compareStoredSeed,
  insertSeed,
} from '../../dist/database/seed/practice-seed-rows.js';
import { acceptsPostgresVersion, expectedCatalogFingerprint, postgresVersionPolicy } from '../../dist/database/postgres-version-policy.mjs';
import { catalog, digest, owner, reader } from './catalog.mjs';

const schemaFingerprint =
  '0f6e1f64dfdfcd94a029c1fe9b05b5f484b4a70b2ff18ed50d14aa3053b3395a';
const sqlHash =
  '56834140172d98889562e19cbd1d614d2fc1a871b5581d7917e0020ef00b5207';
const migration = '001-practice-baseline';
const legacyMigration = 'InitialPracticeAnalyticsSchema1796090400000';
const ledger = 'analytics_migration.sql_baseline';
const commands = ['status', 'apply', 'adopt', 'seed', 'verify'];
const lockTables = practiceTables.map(tablePath).join(', ');

class CompatibilityError extends Error {}
function requireState(condition, message) {
  if (!condition) throw new CompatibilityError(message);
}

function target(env, command) {
  const {
    ANALYTICS_SQL_COMPAT_ENABLED,
    PHASE5_TARGET,
    PHASE5_PORT,
    PHASE5_PASSWORD_FILE,
  } = env;
  const port = Number(PHASE5_PORT);
  requireState(
    commands.includes(command) &&
      ANALYTICS_SQL_COMPAT_ENABLED === 'true' &&
      ['development', 'test'].includes(env.NODE_ENV) &&
      ['tealeaf_p5_fresh', 'tealeaf_p5_clone'].includes(PHASE5_TARGET) &&
      /^\d{4,5}$/.test(PHASE5_PORT ?? '') &&
      port >= 1024 &&
      port <= 65535 &&
      ![3000, 3100, 5184, 5432].includes(port) &&
      PHASE5_PASSWORD_FILE,
    'Explicit disposable database target and migration credential file required.',
  );
  let password;
  try {
    password = readFileSync(PHASE5_PASSWORD_FILE, 'utf8').trim();
  } catch {
    throw new CompatibilityError(
      'Disposable migration credential file is unavailable.',
    );
  }
  requireState(
    /^[a-f0-9]{64}$/.test(password),
    'Disposable migration credential format is invalid.',
  );
  return {
    host: '127.0.0.1',
    database: PHASE5_TARGET,
    port,
    user: owner,
    password,
    connectionTimeoutMillis: 3000,
    statement_timeout: 5000,
    lock_timeout: 2500,
  };
}

async function inspect(client, database, policy, fingerprint) {
  const {
    rows: [identity],
  } = await client.query(`
    SELECT current_database() AS database, current_user AS username,
      current_setting('server_version_num')::int AS version,
      (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls
       OR EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)) AS elevated
    FROM pg_roles r WHERE rolname=current_user
  `);
  requireState(
    identity?.database === database &&
      identity.username === owner &&
      acceptsPostgresVersion(policy, identity.version) &&
      identity.elevated === false,
    'Disposable database identity does not match.',
  );
  const { rows: namespaces } = await client.query(`
    SELECT nspname,pg_get_userbyid(nspowner) owner FROM pg_namespace
    WHERE nspname IN ('analytics_source','analytics_reporting','analytics_identity','analytics_migration')
  `);
  requireState(
    namespaces.length === 4 && namespaces.every((row) => row.owner === owner),
    'Disposable schema ownership does not match.',
  );
  const { rows: objects } = await client.query(`
    SELECT n.nspname || '.' || c.relname AS path, c.relkind
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND c.relkind NOT IN ('i','I')
  `);
  const mapped = new Map(objects.map((row) => [row.path, row.relkind]));
  const hasLedger = mapped.delete(ledger);
  const hasLegacy = mapped.delete('analytics_migration.migration_history');
  const hasLegacySequence = mapped.delete(
    'analytics_migration.migration_history_id_seq',
  );
  requireState(
    hasLegacy === hasLegacySequence,
    'Legacy history objects are incomplete.',
  );
  if (hasLegacy) {
    const { rows } = await client.query(
      'SELECT name,timestamp::text FROM analytics_migration.migration_history',
    );
    requireState(
      rows.length === 1 &&
        rows[0].name === legacyMigration &&
        rows[0].timestamp === '1796090400000',
      'Legacy migration history is incompatible.',
    );
  }
  if (!mapped.size && !hasLedger && !hasLegacy) return { state: 'empty' };
  requireState(
    mapped.size === practiceTables.length &&
      practiceTables.every((table) => mapped.get(tablePath(table)) === 'r'),
    'Unexpected or partial application schema.',
  );
  if (!hasLedger) {
    requireState(
      hasLegacy,
      'Initialized schema has no recognized migration history.',
    );
    return { state: 'legacy' };
  }
  const { rows } = await client.query(
    `SELECT id, sql_sha256, catalog_sha256, origin FROM ${ledger}`,
  );
  const origin = hasLegacy ? 'adopted' : 'fresh';
  requireState(
    rows.length === 1 &&
      rows[0].id === migration &&
      rows[0].sql_sha256 === sqlHash &&
      rows[0].catalog_sha256 === fingerprint &&
      rows[0].origin === origin,
    'SQL migration ledger integrity check failed.',
  );
  return { state: origin };
}

async function verifyPermissions(client, initialized) {
  const {
    rows: [role],
  } = await client.query(
    `
    SELECT rolcanlogin, (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
      OR EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)) AS elevated,
      ('default_transaction_read_only=on'=ANY(rolconfig)) AS readonly,
      has_database_privilege(r.rolname,current_database(),'CONNECT') AS can_connect,
      has_database_privilege(r.rolname,current_database(),'CREATE,TEMP') AS database_write,
      EXISTS (SELECT FROM pg_namespace n WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
        AND has_schema_privilege(r.rolname,n.oid,'CREATE')) AS schema_write,
      has_schema_privilege(r.rolname,'analytics_identity','USAGE') AS identity_read,
      has_schema_privilege(r.rolname,'analytics_migration','USAGE') AS history_read
    FROM pg_roles r WHERE rolname=$1
  `,
    [reader],
  );
  requireState(
    role?.rolcanlogin &&
      role.readonly &&
      role.can_connect &&
      !role.elevated &&
      !role.database_write &&
      !role.schema_write &&
      !role.identity_read &&
      !role.history_read,
    'Disposable runtime role permissions are incompatible.',
  );
  if (initialized) {
    for (const table of practiceTables) {
      const {
        rows: [acl],
      } = await client.query(
        `SELECT
        has_table_privilege($1,$2,'SELECT') AS reads,
        has_table_privilege($1,$2,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') AS writes
      `,
        [reader, tablePath(table)],
      );
      requireState(
        acl.reads === (table.schema !== 'analytics_identity') && !acl.writes,
        'Disposable runtime table permissions are incompatible.',
      );
    }
    const {
      rows: [privateAcl],
    } = await client.query(
      `SELECT EXISTS (
      SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='analytics_migration' AND c.relkind='r'
        AND has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
      ) AS exposes_history`,
      [reader],
    );
    requireState(
      !privateAcl.exposes_history,
      'Migration ledger must remain private.',
    );
  }
}

async function verifyCatalog(client, fingerprint) {
  const actual = await catalog(client);
  requireState(
    actual.fingerprint === fingerprint,
    'Application catalog fingerprint differs from the verified baseline.',
  );
}

async function register(client, origin, fingerprint) {
  await client.query(`CREATE TABLE ${ledger} (
    id text PRIMARY KEY CHECK (id = '001-practice-baseline'),
    sql_sha256 text NOT NULL CHECK (sql_sha256 ~ '^[0-9a-f]{64}$'),
    catalog_sha256 text NOT NULL CHECK (catalog_sha256 ~ '^[0-9a-f]{64}$'),
    origin text NOT NULL CHECK (origin IN ('fresh','adopted')),
    applied_at timestamptz NOT NULL DEFAULT transaction_timestamp()
  )`);
  await client.query(
    `INSERT INTO ${ledger} (id,sql_sha256,catalog_sha256,origin) VALUES ($1,$2,$3,$4)`,
    [migration, sqlHash, fingerprint, origin],
  );
}

async function run(client, database, command, baseline, policy, fingerprint) {
  const {
    rows: [lock],
  } = await client.query(
    'SELECT pg_try_advisory_xact_lock(1796090400) AS acquired',
  );
  requireState(
    lock.acquired,
    'Another practice migration or seed operation is running.',
  );
  const { state } = await inspect(client, database, policy, fingerprint);
  if (state !== 'empty') {
    // Keep catalog verification and data reads stable through the transaction.
    await client.query(`LOCK TABLE ${lockTables} IN SHARE ROW EXCLUSIVE MODE`);
    await verifyCatalog(client, fingerprint);
  }
  await verifyPermissions(client, state !== 'empty');
  const registered = state === 'fresh' || state === 'adopted';
  if (command === 'status')
    return registered
      ? `No pending SQL baselines (${state}).`
      : `Baseline pending (${state}).`;
  if (command === 'apply') {
    if (registered) return 'No pending SQL baselines.';
    requireState(
      state === 'empty' && database === 'tealeaf_p5_fresh',
      'Apply is only allowed on the empty fresh target.',
    );
    await client.query(baseline);
    await verifyCatalog(client, fingerprint);
    await verifyPermissions(client, true);
    await register(client, 'fresh', fingerprint);
    await verifyPermissions(client, true);
    return 'SQL baseline applied.';
  }
  const query = async (statement, values) =>
    (await client.query(statement, values)).rows;
  if (command === 'adopt') {
    if (state === 'adopted') return 'Baseline already registered by adoption.';
    requireState(
      state === 'legacy' && database === 'tealeaf_p5_clone',
      'Adoption requires the initialized TypeORM clone.',
    );
    requireState(
      (await compareStoredSeed(query, buildPracticeSeed())) === 'identical',
      'Adoption requires the exact verified seed dataset.',
    );
    await register(client, 'adopted', fingerprint);
    await verifyPermissions(client, true);
    return 'Existing baseline registered; TypeORM history preserved.';
  }
  requireState(
    registered,
    'Register the reviewed SQL baseline before seed operations.',
  );
  const seed = buildPracticeSeed();
  if ((await compareStoredSeed(query, seed)) === 'identical') {
    return command === 'verify'
      ? 'Stored rows exactly match all 123 fixture records.'
      : 'Identical seed already present. No writes.';
  }
  requireState(command === 'seed', 'No disposable seed dataset is present.');
  await insertSeed(query, seed);
  requireState(
    (await compareStoredSeed(query, seed)) === 'identical',
    'Seed verification failed.',
  );
  return 'Committed 123 synthetic records.';
}

async function main() {
  const command = process.argv[2];
  requireState(process.argv.length === 3, 'Provide one compatibility command.');
  const policy = postgresVersionPolicy(process.env);
  if (policy.profile === 'pg17-isolated') {
    requireState(process.env.PHASE5_TARGET === 'tealeaf_p5_fresh' && command !== 'adopt',
      'PostgreSQL 17 verification requires a fresh isolated target.');
  }
  const fingerprint = expectedCatalogFingerprint(policy, schemaFingerprint,
    process.env.ANALYTICS_POSTGRES_17_CATALOG_SHA256);
  const config = target(process.env, command);
  // Canonical LF bytes keep the content hash stable across checkout settings.
  const baseline = readFileSync(
    new URL('./001-practice-baseline.sql', import.meta.url),
    'utf8',
  ).replaceAll('\r\n', '\n');
  requireState(
    digest(baseline) === sqlHash,
    'Reviewed SQL baseline content hash differs.',
  );
  const client = new pg.Client(config);
  try {
    await client.connect();
    await client.query('BEGIN');
    try {
      const message = await run(client, config.database, command, baseline, policy, fingerprint);
      await client.query('COMMIT');
      console.log(message);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  } finally {
    await client.end().catch(() => undefined);
  }
}

try {
  await main();
} catch (error) {
  console.error(
    error instanceof CompatibilityError || error instanceof SeedError
      ? error.message
      : 'Compatibility operation failed. Transaction rolled back if started. Database details redacted.',
  );
  process.exitCode = 1;
}
