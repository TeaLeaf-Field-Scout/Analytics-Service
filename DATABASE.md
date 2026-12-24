# Standalone PostgreSQL development

These are instructions for a separately approved disposable setup. Use PostgreSQL 18.7 and the checked-in SQL compatibility CLI with Drizzle ORM. A Drizzle Kit configuration would introduce a second migration path and is not needed. Direct Postman calls can use backend fixture mode without any database.

## Disposable instance and reporting seed

Use a unique Compose project name and verify the exact local PostgreSQL image identity before launch. The Compose configuration refuses to pull images and binds the server to 127.0.0.1:15436 by default. Set the administrator password-file path outside the candidate. Start only the new owned project after port ownership and execution are approved.

    docker compose -p tealeaf-db-<unique-id> up -d

In the disposable instance, use the administrator only for initial role/database creation. Create LOGIN roles tealeaf_p5_migrator and tealeaf_p5_reader with separate credentials. Create tealeaf_p5_fresh owned by the migrator. Revoke PUBLIC database access, then grant the reader CONNECT only. Revoke PUBLIC CREATE on the public schema. Set the reader role's default_transaction_read_only to on at role level. Create analytics_identity, analytics_source, analytics_reporting and analytics_migration owned by the migrator. Give neither role elevated role attributes or role memberships. Assign credentials using the approved secret mechanism, with 64 hexadecimal characters in the migrator password file.

Run the following from the backend with NODE_ENV=test, ANALYTICS_SQL_COMPAT_ENABLED=true, PHASE5_TARGET=tealeaf_p5_fresh, PHASE5_PORT=15436 and PHASE5_PASSWORD_FILE pointing to the migrator file.

    npm run migration:status
    npm run migration:run
    node scripts/sql-compat/run.mjs seed
    npm run migration:verify

The CLI creates the 14 reporting tables and ledger, applies the reader grants, seeds 123 records, and verifies exact equality. The reader has SELECT only on source and report tables. The migration history and Identity tables are outside that reader's grants. Use migration:adopt only with a separately authorized legacy clone that has its authentic history. Never manufacture a legacy ledger.

## Separate runtime database and audit provisioning

Back up the verified synthetic reporting tables with pg_dump in custom format, selecting schemas analytics_identity, analytics_source and analytics_reporting. Preserve the original fresh database and its migration ledger separately. Create a dedicated tealeaf_analytics_practice target and restore the three-schema archive into that empty target as its owner with --no-owner --no-privileges. Keep the runtime reader separate from the owner. Create tealeaf_analytics_runtime as a non-elevated, read-only LOGIN role. Revoke PUBLIC access and CREATE, grant CONNECT, and grant USAGE only on analytics_source and analytics_reporting. Grant SELECT only on the 12 reporting tables listed in scripts/sql-compat/001-practice-baseline.sql. Keep it out of Identity, migration and audit tables.

For plain PostgreSQL report reads, point the backend env example at the dedicated practice database on its actual loopback port. The guarded local Estate export specifically requires the practice database on port 5432, backend port 3100, and file-based credentials. Use 5432 only on an approved disposable environment where the port is free. Otherwise leave export verification deferred. The legacy trial clone remains a separate existing mode.

For separately approved audit setup, create non-elevated LOGIN tealeaf_analytics_export_writer and non-login tealeaf_export_trial_writer before applying the unchanged retained scripts/export-audit/002-export-events.sql to the disposable practice target. The latter role is referenced by the retained DDL. Grant the local writer CONNECT, USAGE on analytics_reporting, and only INSERT on the columns listed in the retained SQL. Do not grant role membership or read, update, delete or schema creation permissions. Apply the marker the guard checks with COMMENT ON TABLE analytics_reporting.export_events IS 'tealeaf-phase256:002-export-events'. Leave the reporter database profile and its reader permissions intact. Keep the audit table out of the fresh compatibility target, whose verifier accepts an exact reporting catalogue.

Use all seven secret-file variables in .env.example. The app initializes the guard only when explicitly enabled. A successful Estate GET with the authorized synthetic bearer returns a short-lived view token. Use the same bearer, report snapshot version, token and normalized filters for export. The audit insert must commit before artifact delivery. No production provider is configured here.

## Backup and recovery

Before an approved mutation, use pg_dump -Fc with the exact disposable host, port and database, store the archive outside the candidate, and record its SHA-256. Use pg_restore --list before restoring. Restore into a new approved empty database, recreate only its required role ACLs, and verify constraints, seed equality where applicable and reader/writer boundaries. Never restore over an existing database. Stop and remove only the exact approved disposable project and its owned volume after a recovery check. Database, migration, seed, backup/restore and audit commands have not been executed for this candidate.
