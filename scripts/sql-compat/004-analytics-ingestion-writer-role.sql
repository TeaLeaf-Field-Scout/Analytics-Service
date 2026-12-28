-- Stage B: Forward-only least-privilege ingestion writer role provisioning.
-- Do NOT modify 001-practice-baseline.sql, 002-export-events.sql, or 003-analytics-ingestion.sql.
-- Apply ONLY in an approved database environment where schema analytics_ingestion exists.
-- Assign credentials externally via an approved secret mechanism (never commit passwords).

CREATE ROLE analytics_ingestion_writer
  NOLOGIN
  NOSUPERUSER
  NOCREATEDB
  NOCREATEROLE
  NOINHERIT
  NOREPLICATION
  NOBYPASSRLS;

-- Explicit denial of DDL and cross-service/unrelated schema access.
REVOKE ALL ON SCHEMA public FROM analytics_ingestion_writer;
REVOKE ALL ON SCHEMA analytics_identity FROM analytics_ingestion_writer;
REVOKE ALL ON SCHEMA analytics_reporting FROM analytics_ingestion_writer;
REVOKE ALL ON SCHEMA analytics_source FROM analytics_ingestion_writer;

-- Minimum privileges strictly on Analytics ingestion inbox/projection tables.
GRANT USAGE ON SCHEMA analytics_ingestion TO analytics_ingestion_writer;
REVOKE ALL ON ALL TABLES IN SCHEMA analytics_ingestion FROM analytics_ingestion_writer;

GRANT SELECT, INSERT, UPDATE ON TABLE analytics_ingestion.event_inbox TO analytics_ingestion_writer;
GRANT SELECT, INSERT, UPDATE ON TABLE analytics_ingestion.aggregate_versions TO analytics_ingestion_writer;
GRANT SELECT, INSERT, UPDATE ON TABLE analytics_ingestion.source_watermarks TO analytics_ingestion_writer;
