import { NestFactory } from '@nestjs/core';
import { DatabaseModule } from './database.module.js';
import { sql } from 'drizzle-orm';
import {
  DRIZZLE_CONNECTION,
  type DrizzleConnection,
} from './drizzle.connection.js';
import { acceptsPostgresVersion, postgresVersionPolicy } from './postgres-version-policy.mjs';
import { practiceTables } from './schema/practice-schema-v1.js';

async function checkDatabase(): Promise<void> {
  const context = await NestFactory.createApplicationContext(DatabaseModule, {
    logger: false,
    abortOnError: false,
  });
  try {
    const connection = context.get<DrizzleConnection>(DRIZZLE_CONNECTION);
    const { rows } = await connection.readOnly((tx) =>
      tx.execute(sql`
SELECT 1 AS value, current_database() AS database, current_user AS username,
       current_setting('server_version_num') AS version,
       (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls
        OR EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)) AS elevated,
       has_database_privilege(current_database(), 'CREATE') AS can_create_schema,
       EXISTS (
         SELECT FROM pg_namespace
         WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
           AND has_schema_privilege(oid, 'CREATE')
       ) AS can_create_in_schema,
       has_database_privilege(current_database(), 'TEMP') AS can_create_temp,
       (current_setting('default_transaction_read_only') = 'on') AS read_only_default,
       (SELECT count(*)::int FROM pg_tables
        WHERE schemaname !~ '^pg_' AND schemaname NOT IN ('information_schema', 'analytics_migration')) AS non_system_tables
FROM pg_roles AS r WHERE r.rolname = current_user
`),
    );
    const status = rows[0];
    if (
      rows.length !== 1 ||
      status.value !== 1 ||
      status.database !== 'tealeaf_analytics_practice' ||
      status.username !== 'tealeaf_analytics_runtime' ||
      !acceptsPostgresVersion(postgresVersionPolicy(process.env), status.version) ||
      status.elevated ||
      status.can_create_schema ||
      status.can_create_in_schema ||
      status.can_create_temp ||
      !status.read_only_default ||
      status.non_system_tables !== practiceTables.length
    ) {
      throw new Error(
        'The local database failed the expected version, role or schema inventory checks.',
      );
    }
    console.log(JSON.stringify(status, null, 2));
  } finally {
    await context.close();
    console.log('Nest database context closed.');
  }
}

try {
  await checkDatabase();
} catch {
  console.error(
    'Analytics database check failed. Verify explicit enablement, local settings, credentials and server availability.',
  );
  process.exitCode = 1;
}
