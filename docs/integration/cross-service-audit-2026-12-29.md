# Cross-Service Contract Audit Summary (2026-12-29)

Read-only audit of all 7 repositories in `https://github.com/TeaLeaf-Field-Scout` against TeaLeaf Analytics Stage F (`backend/` on `feature/backend-foundation`).

> **Stage F Posture:** No live Identity v2 verifier, event consumer, or outbox polling loop is wired into `src/app.module.ts`. `jwks-rs256-verifier.ts` remains strictly `RS256`-only, and `REV-BASELINE-01` remains strictly 5-status.

---

## Service-by-Service Findings

### 1. `identity-service` (`main` @ `fedf030`)
- Signs JWTs with **`HS256`** (`JWT_SECRET`); no RSA keys or `/.well-known/jwks.json` endpoint exist.
- JWT `sub` is an internal **UUID** (not `USR-*`); payload omits **`role`** and **`nbf`**.
- `analytics.report.read_scoped` and `analytics.estate.export_scoped` are **`'approved'`** (not `'active'`) in `src/domain/permissions.ts`.
- `POST /api/v2/internal/authorization/evaluate` throws outside `NODE_ENV=test`, is absent from `AppModule`, and `supported()` is closed strictly to `caller === 'Review'`.
- `maxPairs = 16` (vs Analytics `MAX_AUTHORIZED_PAIRS = 100`).
- Evaluator DTO mismatch: `{ permission, scope/scopes }` → `{ decision: 'ALLOW'|'DENY', subject, scopes, authorizationVersion, sessionExpiresAt, validUntil }` vs Analytics `{ permission }` → `{ allowed, pairs }`.
- CORS `allowedHeaders` (`Content-Type`, `Authorization`, `X-Correlation-Id`) omits `Idempotency-Key`.
- See `docs/integration/identity-v2-compatibility-matrix.md` for full matrix details.

### 2. `tealeaf-cases-service` (`feature/cases-backend` @ `8ea094a`)
- **Outbox persistence exists** (`outbox_events` table in `src/infrastructure/database/schema.ts`), inserting `CaseLinked`, `DiagnosisConfirmed`, `CaseClosed`, and `CatalogVersionPublished`.
- **Missing outbound transport:** No `GET /api/v1/integrations/outbox` pull endpoint, worker, or cron publisher. Only inbound push routes (`POST /api/v1/integrations/events/referral-created`, `.../revision-applied`) exist, guarded by `x-service-token`.
- **Envelope gaps vs v0.9 / `003-analytics-ingestion.sql`:** `outbox_events` lacks `eventVersion`, `occurredAt`, `correlationId`, and `aggregateVersion`.
- **Gate G4 payload gaps (verified fail-closed by `cases-audit-compatibility.spec.ts`):**
  - `CaseLinked`: emits `{ caseId, referralId, observationId, estateId, linkedBy }` — missing `divisionId` and `linkedAt`.
  - `DiagnosisConfirmed`: emits `{ caseId, diagnosisId, diseaseId, catalogVersionPinned, severity, recordedBy }` — missing `referralId`, `observationId`, `estateId`, `divisionId`, `confirmedAt` (and optional `diseaseName`).
  - `CatalogVersionPublished`: emits `{ versionNumber, previousVersion, publishedBy, releaseNotes, diseaseCount }` — uses `versionNumber` instead of `{ catalogId, version }`.
  - `CaseClosed`: emits `{ caseId, estateId, closedBy, closedAt }` — aligns on `caseId` + `closedAt`.
- **Catalog read DTOs (pure compatibility mappers added in `upstream-contract-reconciliation.ts`):**
  - `GET /api/v1/catalog/active` returns `{ activeVersion, diseases }` wrapper with `activeVersion.status = 'Active'` (capitalized) rather than an unpaginated array.
  - `GET /api/v1/catalog/diseases` returns unpaginated `DiseaseSummaryDto[]` using field **`name`** instead of **`displayName`**.
- **Auth:** Defaults to `AUTH_MODE=dev_headers`; `AUTH_MODE=jwt` always fails closed (`'JWT verification is not yet configured'`).

### 3. `tealeaf-capture-service` (`main` @ `b782474`)
- **No outbox or event emitters:** No `capture.observation.submitted.v1` or `capture.revision.applied.v1` publishing exists yet.
- **`ID-14` scope ID assumption:** `estate_id` / `division_id` columns in `src/infrastructure/database/capture-schema/shared.ts` currently use **UUID**, not canonical `EST-*` / `DIV-*`.
- **HTTP surface:** Only `/api/v1/pending-submissions/*` routes exist (`GET /api/v1/observations/:id/evidence` expected by Cases is not implemented).
- **CORS:** No `enableCors()` call in `src/main.ts`.
- Has an isolated `Rs256TokenVerifier` (`src/common/auth/rs256-token-verifier.ts`) matching Analytics's RS256 expectation.

### 4. `review-service`
- **Empty repository** (no commits or files). `ExpertReviewRequested` schema, outbox, and backend status enforcement are unimplemented.

### 5. `Frontend-` (`main` @ `ea3dbb9`)
- **Review status drift vs `REV-BASELINE-01`:** `src/features/review/domain/models.ts` defines **8 statuses** (`submitted`, `resubmitted`, `in_review`, `flagged`, `correction_requested`, `referred`, `decision`, `verified`). Analytics `REV-BASELINE-01` strictly enforces **5** (`submitted`, `in_review`, `verified`, `flagged`, `correction_requested`) and rejects `resubmitted` / `referred`.
- **Analytics integration:** `sharedSessionAnalyticsAdapter.ts` does not exist on `main` yet; `AnalyticsShell.tsx` still uses the local cookie/CSRF `/api/v1/local-auth/*` flow, and `httpAnalyticsAdapter.ts` returns `contractPending`.
- **`httpClient.ts` signature:** `baseUrl` accepts `string | (() => string)` on `Frontend-` `main`.

### 6. `backend-Analytics` (`main` @ `a54f76a` vs `feature/backend-foundation` @ `dcee135`)
- `feature/backend-foundation` is **6 commits ahead** of `origin/main` (Stage A–F docs, Gate G4 lock, `REV-BASELINE-01`, 100-pair cap, readiness probe, ingestion writer role, export column alignment).
- No dedicated API Gateway repository exists in the org; services configure CORS individually.
