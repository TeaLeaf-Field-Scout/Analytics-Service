# Analytics API & Upstream Event Contract Inventory (Stage F)

**Status:** Reconciled Baseline (Isolated — Zero Live Consumers, Zero Live Identity v2 Wiring)  
**Shared Standard Reference:** Master Integration Standard v0.9 (`8`-field wire envelope: `eventId`, `eventType`, `eventVersion`, `occurredAt`, `correlationId`, `aggregateId`, `aggregateVersion`, `payload` + separate out-of-band `IngestionMetadata`)

---

## 1. Analytics Backend HTTP Endpoints

| Method | Path | Controller | Mode / Flag Status | Contract Status | Owner |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/` | `app.controller.ts` | Always enabled (smoke check) | Frozen | Analytics |
| `GET` | `/health`, `/api/v1/health` | `health.controller.ts` | Always enabled (`Cache-Control: private, no-store`) | Frozen | Analytics |
| `GET` | `/ready` | `health.controller.ts` | Always enabled (`200` / `503` via `DATABASE_READINESS_PROBE`) | Frozen | Analytics |
| `GET` | `/analytics/dashboard` | `analytics.controller.ts` | Legacy fixture compatibility route | Deprecated / Fixture-Only | Analytics |
| `GET` | `/api/v1/analytics/dashboard` | `analytics-reports.controller.ts` / `exact-dashboard.controller.ts` | Fixture (default) or Protected Synthetic (`X-Analytics-Mode: protected-synthetic-dashboard`) | Verified (Fixture/Synthetic); Live Auth **Pending Identity v2** | Analytics |
| `GET` | `/api/v1/analytics/estates` *(alias: `/analytics/estates`)* | `analytics-reports.controller.ts` / `exact-estate-report.controller.ts` | Fixture or Protected Synthetic (`expertReferrals` added in Stage D) | Verified (Fixture/Synthetic); Live Auth **Pending Identity v2** | Analytics |
| `GET` | `/api/v1/analytics/divisions` *(alias: `/analytics/divisions`)* | `analytics-reports.controller.ts` / `exact-division-report.controller.ts` | Fixture or Protected Synthetic | Verified (Fixture/Synthetic); Live Auth **Pending Identity v2** | Analytics |
| `GET` | `/api/v1/analytics/observations` *(alias: `/analytics/observations`)* | `analytics-reports.controller.ts` / `exact-observation-report.controller.ts` | Fixture or Protected Synthetic (5-status `REV-BASELINE-01`) | Verified (Fixture/Synthetic); Live Auth **Pending Identity v2** | Analytics |
| `GET` | `/api/v1/analytics/diseases` *(alias: `/analytics/diseases`)* | `analytics-reports.controller.ts` / `exact-disease-report.controller.ts` | Fixture or Protected Synthetic | Verified (Fixture/Synthetic); Live Auth **Pending Identity v2** | Analytics |
| `GET` | `/api/v1/analytics/suspected-vs-confirmed` *(alias: `/analytics/suspected-vs-confirmed`)* | `analytics-reports.controller.ts` / `exact-comparison-report.controller.ts` | Fixture or Protected Synthetic | Verified (Fixture/Synthetic); Live Auth **Pending Identity v2** | Analytics |
| `GET` | `/api/v1/analytics/bottlenecks` *(alias: `/analytics/bottlenecks`)* | `analytics-reports.controller.ts` / `exact-bottlenecks-report.controller.ts` | Fixture or Protected Synthetic (official SLA/overdue disabled in protected mode) | Verified (Fixture/Synthetic); SLA **Pending Owner** | Analytics |
| `GET` | `/api/v1/analytics/filters` *(alias: `/analytics/filters`)* | `analytics-reports.controller.ts` / `exact-filters-report.controller.ts` | Fixture or Protected Synthetic (5-status `REV-BASELINE-01`) | Verified (Fixture/Synthetic); Live Auth **Pending Identity v2** | Analytics |
| `GET` | `/api/v1/analytics/freshness` *(alias: `/analytics/freshness`)* | `analytics-reports.controller.ts` | Fixture-only (protected `/freshness` disabled pending live source freshness) | **Pending Upstream Freshness** | Analytics |
| `POST` | `/api/v1/analytics/estates/export` | `estate-export.controller.ts` / `exact-estate-pdf.controller.ts` | Protected Synthetic PDF/XLSX (120s HMAC proof, dual permissions, audit-before-bytes, `429 RATE_LIMIT_EXCEEDED`) | Verified (Synthetic); Live Auth **Pending Identity v2** | Analytics |

---

## 2. Upstream Event Contracts (Isolated — Zero Live Consumers)

All upstream events are reconciled strictly via the **8-field Master Standard v0.9 wire envelope** + separate `IngestionMetadata` (`producerId`, `aggregateType`, `previousAggregateVersion`).

| Event Type | Upstream Owner | Wire Envelope & Adapter | Guarantees Verified (Isolated) | Contract Status |
| --- | --- | --- | --- | --- |
| `capture.observation.submitted.v1` | **Capture** | `synthetic-capture-ingestion.ts` + `postgres-durable-event-inbox.ts` | Idempotent dedupe, conflict rejection, aggregate version check, out-of-order `version-gap`, snapshot cutoff, rejects `photoBytes`/`signedUrl`/`latitude`/`longitude`/`gps` | **Verified (Isolated G3)** — **Pending** final shared envelope freeze |
| `capture.revision.applied.v1` | **Capture** | `synthetic-capture-ingestion.ts` + `effective-revision.ts` | Effective revision reconciliation without duplicating distinct `OBS-*` count | **Verified (Isolated G3)** — **Pending** final shared envelope freeze |
| `ExpertReviewRequested` | **Review** | `upstream-contract-reconciliation.ts` | Initiates referral linkage with **nullable `caseId`** prior to `CaseLinked`; 5-status Review enum (`REV-BASELINE-01`: `submitted`, `in_review`, `verified`, `flagged`, `correction_requested`) | **Pending Owner Sign-Off** (proposed event name & DTO) |
| `CaseLinked` *(alias: `ExpertCaseLinked`)* | **Cases** *(corr. w/ Review)* | `upstream-contract-reconciliation.ts` | Links `referralId` → `caseId`; rejects conflicting re-linkage to a different `caseId` | **Pending Owner Sign-Off** (canonical event name reconciliation: `CaseLinked` vs `ExpertCaseLinked`) |
| `DiagnosisConfirmed` | **Cases** | `upstream-contract-reconciliation.ts` | Deterministic precedence (`confirmedAt DESC, diagnosisId ASC`); **immutable v1 posture** (rejects mutation of existing `diagnosisId` as `conflict`) | **Verified (Isolated G4)** — **Pending** final shared envelope freeze |
| `CaseClosed` | **Cases** | `upstream-contract-reconciliation.ts` | Marks linked referral/case `closed` with `closedAt`; handles out-of-order arrival as `version-gap` | **Pending Owner Sign-Off** |
| `CatalogVersionPublished` | **Cases** | `upstream-contract-reconciliation.ts` | Records published catalog versions; rejects conflicting re-publish of same `(catalogId, version)` | **Pending Owner Sign-Off** |

---

## 3. Isolated Pending-Contract Data Models (No Exclusion Rules Active)

| Model | File | Owner | Status |
| --- | --- | --- | --- |
| `CaptureQuarantineRecord` | `src/analytics/domain/quarantine.models.ts` | **Capture** | **Pending upstream owner contract confirmation** (isolated; no public API fields; no exclusion rules active) |
| `ReviewQuarantineRecord` | `src/analytics/domain/quarantine.models.ts` | **Review** | **Pending upstream owner contract confirmation** (isolated; no public API fields; no exclusion rules active) |

---

## 4. Open Reconciliation Items by Owner

- **Central Identity (`docs/integration/identity-v2-compatibility-matrix.md`):** JWT `sub` semantics (`USR-*` vs UUID), S2S auth mechanism, evaluator DTO freeze, per-env `iss`/`aud`/JWKS, revocation SLA, and error envelope reconciliation.
- **Capture:** Final shared wire envelope freeze, authoritative `CaptureQuarantineRecord` state vocabulary & exclusion rules, and live freshness SLA.
- **Review:** Final confirmation of `ExpertReviewRequested` DTO, canonical linkage event correlation (`referralId`), `ReviewQuarantineRecord` vocabulary & exclusion rules, and official SLA/overdue thresholds.
- **Cases:** Canonical linkage event name (`CaseLinked` vs `ExpertCaseLinked`), final `DiagnosisConfirmed`/`CaseClosed`/`CatalogVersionPublished` DTO freeze, and whether diagnosis invalidation events are introduced post-v1.
- **Analytics (Completed in Stage C follow-up):** `PostgresDurableEventInbox` now uses `INSERT_STALE_EVENT_INBOX_SQL` (`ON CONFLICT DO NOTHING`) so stale distinct-`eventId` events reusing an already-applied `aggregate_version` return `'stale'` deterministically without failing on `event_inbox_aggregate_version_uq` (`23505`). `scripts/sql-compat/catalog.mjs` now orders indexes deterministically by `(i.nspname, i.relname, i.definition)`.
