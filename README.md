# TeaLeaf Field Scout Analytics service

This NestJS service provides Estate and Division reports for local practice and review. It uses strict TypeScript, Express, Drizzle ORM, pg and Vitest. The verified review toolchain is Node.js 24.23.0 and npm 11.21.3. Confirm the common team versions before integration.

## Local setup

Run these commands from the backend directory in an approved development environment. Install from the committed lockfile.

```sh
npm ci
npm run build
```

Set the variables in [.env.example](.env.example) in the launching environment or use the explicit Node environment file option below. Use an untracked local `.env` only. This example selects fixture mode and enables Swagger. With these settings the application binds to loopback.

```sh
node --env-file=.env dist/main.js
```

Open `http://127.0.0.1:3100/api/docs` for the generated OpenAPI UI. Swagger requires explicit enablement in development or test. Export requests require the separately configured local export guard.

## Reporting routes

- `GET /api/v1/analytics/dashboard`
- `GET /api/v1/analytics/estates`, `/divisions`, `/observations`, `/diseases`
- `GET /api/v1/analytics/suspected-vs-confirmed`, `/bottlenecks`, `/filters`, `/freshness`
- `POST /api/v1/analytics/estates/export` for PDF and XLSX

The shortened paths in the list use the `/api/v1/analytics` prefix. Existing compatibility aliases remain available. See the OpenAPI UI for parameters, responses and the scoped Estate export flow. The guarded flow binds the export to a scoped Estate view and requires successful audit recording before returning the file.

## Local PostgreSQL

See [Standalone PostgreSQL development](DATABASE.md) for the disposable Compose setup, synthetic seed verification, separate audit provisioning and recovery.

The retained practice baseline is PostgreSQL 18.7 on loopback. Provision the dedicated practice database and restricted runtime role through the separately approved local database procedure. Enable it with `NODE_ENV=development`, `ANALYTICS_DATA_SOURCE=postgres`, and `ANALYTICS_DB_ENABLED=true`. The standard practice target uses `ANALYTICS_DB_HOST=127.0.0.1`, port `5432`, database `tealeaf_analytics_practice`, and user `tealeaf_analytics_runtime`. Supply exactly one of `ANALYTICS_DB_PASSWORD` or `ANALYTICS_DB_PASSWORD_FILE` from the approved local setup. The reporting runtime requires restricted permissions.

The SQL compatibility CLI targets separately provisioned disposable databases and requires the explicit `ANALYTICS_SQL_COMPAT_ENABLED`, `PHASE5_TARGET`, `PHASE5_PORT` and `PHASE5_PASSWORD_FILE` settings. Use `npm run migration:status` to inspect migration state. With specific database approval, `npm run migration:run` applies the reviewed baseline only to an empty fresh target and `npm run migration:adopt` registers the reviewed legacy clone. Use `npm run migration:verify` to compare the stored synthetic dataset. Database writes and export audit writes require their own approved setup.

### Database model and provisioning boundaries

The SQL compatibility baseline defines 14 tables under `analytics_identity`, `analytics_source`, and `analytics_reporting`. Drizzle maps those tables for local reporting. The migration entry point uses the checked-in SQL compatibility CLI. This candidate does not include a Drizzle Kit or Docker Compose configuration. Use the separately approved local provisioning procedure.

```mermaid
erDiagram
    ESTATES ||--o{ DIVISIONS : contains
    USERS ||--o{ ESTATE_ACCESS_GRANTS : holds
    ESTATES ||--o{ ESTATE_ACCESS_GRANTS : scopes
    DIVISIONS |o--o{ ESTATE_ACCESS_GRANTS : narrows
    DIVISIONS ||--o{ OBSERVATIONS : contains
    DISEASES |o--o{ OBSERVATIONS : suspected_as
    DISEASES ||--o{ DISEASE_VERSIONS : versions
    OBSERVATIONS ||--o{ OBSERVATION_REVIEW_HISTORY : records
    OBSERVATIONS ||--o{ EXPERT_REFERRALS : generates
    EXPERT_REFERRALS ||--o| CASES : links
    CASES ||--o{ DIAGNOSES : receives
    DISEASES ||--o{ DIAGNOSES : classifies
    REPORT_SNAPSHOTS ||--o{ REPORT_SNAPSHOT_DATASETS : captures
    REPORT_DATASETS ||--o{ REPORT_SNAPSHOT_DATASETS : describes
    EXPORT_EVENTS {
        uuid export_id PK
        text snapshot_version
    }
```

An access grant always references a user and Estate. A grant with a Division uses the composite Estate/Division foreign key. Observations are Division-scoped and can omit a suspected disease. Review history is keyed by observation and sequence. Each referral can have at most one Case. Cases can have multiple diagnoses, with nullable confirmation and invalidation times. Catalogue versions use disease and version as their key. Each snapshot has a unique source version and can record per-dataset freshness. Scope, time and relationship indexes support the report reads.

The observation table represents one reportable observation per source ID. Review history records workflow state and pending corrections. The baseline has no separate Capture revision table or effective revision pointer. Historical Block, GPS, accuracy and raw measurement data stay under their existing source ownership pending a projection contract.

The disposable compatibility seed contains 123 synthetic records. The restricted migration owner `tealeaf_p5_migrator` applies or adopts the baseline. The disposable `tealeaf_p5_reader` and practice `tealeaf_analytics_runtime` are reporting identities. Separate setup is required for synthetic audit persistence. The retained export audit migration defines `analytics_reporting.export_events` with a UUID primary key, a recorded-time index, checked synthetic artifact metadata and restricted insert privileges. The application records the snapshot version as text. The audit table declares no snapshot foreign key, and the compatibility baseline does not create it. The guarded disposable audit writer is `tealeaf_export_trial_writer`. A future projection writer requires a separate approved role and contract.

Deferred database verification covers fresh apply and legacy adoption, seed equality and mismatch rejection, rollback and recovery, role permissions, scoped reads and snapshot consistency, and separately provisioned PDF/XLSX audit persistence. Existing migration history and seed data are retained.

## Verification and integration

```sh
npm exec --offline -- tsc --noEmit
npm run lint
npm run build
npm test
npm run test:e2e
```

Use the test commands only in the approved test environment. The report-service spec includes a fixture-only projection scenario with an effective observation, a pending correction, and an excluded Division. Its initial effectiveness is a synthetic assumption.

Production integration depends on approved Identity and Gateway principal verification, reporting role and scope mapping, Capture revision contracts, Review and Cases contracts, and an approved writer and audit boundary. The current local PostgreSQL and synthetic modes serve development and test. The production endpoints require a separately approved integration design and acceptance run. Retain source-owned identifiers and preserve existing historical Block handling.
