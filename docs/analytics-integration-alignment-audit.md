# Analytics Integration Alignment — Phase 1: Read-Only Contract Audit

**Audited Workspace:** `C:\Users\udith\Desktop\TeaLeaf-Microservices\Analytics-Phase-2C-Hardening-9aa92acd\backend`  
**Audit Date:** 2026-12-22  
**Mode:** Strictly read-only audit deliverable (no application source, tests, existing proposal docs, database, dependencies, or Git state modified).

---

## 1. Executive Summary & Overall Verdict

**Overall Verdict:** `PARTIALLY ALIGNED — BLOCKED ON MISSING & UNRATIFIED UPSTREAM CONTRACTS`

This audit compares the Phase 2C isolated Analytics hardening workspace against:
- The shared Master Integration Standard (`TeaLeaf_Master_Integration_Standard.pdf`, Version 0.9 — proposed team baseline, 15 December 2026).
- Existing outgoing Analytics draft specifications in `Team-Integration-Materials\Analytics-Outgoing\`.
- The user-supplied Capture P0 DTOs draft 6 reference (`Capture_P0_DTOs_draft6.md`).

### Key Conclusions

1. **Confirmed Envelope Incompatibility:** The Master Integration Standard defines an **8-field** top-level event envelope (Section 12, p. 13). Phase 2C (`durable-event-inbox.ts`) enforces an exact **11-field** top-level envelope by adding mandatory `producerId`, `aggregateType`, and `previousAggregateVersion` keys. Any conforming 8-field Master Standard event is currently rejected as `invalid-envelope`.
2. **Missing Evidence (`Capture_P0_DTOs_draft6.md`):** A recursive workspace search across `C:\Users\udith\Desktop\TeaLeaf-Microservices` (including `Team-Integration-Materials`) confirmed that **`Capture_P0_DTOs_draft6.md` is NOT present** in the workspace. Its exact DTO field definitions, sample JSON, and conditional cursor contract could **not** be directly verified and are **not invented** here.
3. **Important Pagination Correction:** Contrary to the assumption that Analytics uses `page/limit` pagination, the Analytics backend **already implements HMAC-SHA256 signed opaque cursor pagination** on both paged endpoints (`suspected-vs-confirmed` and `bottlenecks`), applying authorization scope **before** pagination.
4. **Consumer-Independent Readiness:** Analytics can prepare a clean, consumer-independent 8-field envelope + out-of-band `IngestionContext` design and address existing Phase 2C inbox caveats without assuming any unconfirmed Capture, Cases, or Identity payload contract.
5. **No Production Readiness Claim:** Live event consumption, Cases integration, Identity v2/JWKS verification, event transport, and PostgreSQL ingestion migrations remain blocked on missing and unratified upstream contracts.

### Evidence Classification Legend

Throughout this report, findings are explicitly tagged as:
- **CONFIRMED FACT:** Directly observed in inspected source files or documents.
- **MISSING EVIDENCE:** Referenced document or contract not present in the workspace; contents not fabricated.
- **PROPOSAL:** Draft or conditional team recommendation, not yet formally approved.
- **ASSUMPTION / OPEN QUESTION:** Requires explicit confirmation from service owners or the team.

### Inspected Files & Documents

| Category | Path | Status |
| --- | --- | --- |
| Master Standard | `Team-Integration-Materials\TeaLeaf_Master_Integration_Standard.pdf` (v0.9, 15 Dec 2026, pp. 1–21) | Inspected (**PROPOSAL** baseline, not signed contract) |
| Outgoing Analytics Drafts | `Team-Integration-Materials\Analytics-Outgoing\ANALYTICS_EVENT_INGESTION_DESIGN_v0.1-DRAFT.md` | Inspected (**PROPOSAL**) |
| Outgoing Analytics Drafts | `Team-Integration-Materials\Analytics-Outgoing\ANALYTICS_INTEGRATION_SPECIFICATION_v0.1-DRAFT.md` | Inspected (**PROPOSAL**) |
| Outgoing Analytics Drafts | `Team-Integration-Materials\Analytics-Outgoing\ANALYTICS_IDENTITY_REQUIREMENTS_v0.1-DRAFT.md` | Inspected (**PROPOSAL**) |
| Capture P0 DTOs Draft 6 | `Capture_P0_DTOs_draft6.md` | **MISSING EVIDENCE** (not found in workspace) |
| Phase 2C Event Inbox Contract | `src/analytics/application/durable-event-inbox.ts` | Inspected (**CONFIRMED FACT**) |
| Phase 2C Reference Adapter | `src/analytics/infrastructure/in-memory-durable-event-inbox.ts` | Inspected (**CONFIRMED FACT**) |
| Phase 2C Inbox Unit Tests | `src/analytics/application/durable-event-inbox.spec.ts` | Inspected (**CONFIRMED FACT**) |
| Phase 2C PG Schema Proposal | `docs/analytics-ingestion-postgresql-proposal.md` | Inspected (**CONFIRMED FACT** — proposal-only doc) |
| Earlier Synthetic Capture Prototype | `src/analytics/application/synthetic-capture-ingestion.ts` | Inspected (**CONFIRMED FACT**) |
| Earlier Revision Model | `src/analytics/domain/effective-revision.ts` | Inspected (**CONFIRMED FACT**) |
| Domain & Repository Models | `src/analytics/domain/analytics.models.ts`, `src/analytics/application/analytics.repository.ts` | Inspected (**CONFIRMED FACT**) |
| PostgreSQL Queries | `src/analytics/infrastructure/postgres-report-queries.ts` | Inspected (**CONFIRMED FACT**) |
| Query Parsing & Pagination | `src/analytics/application/report-query.ts`, `src/analytics/application/detail-reports.ts`, `src/analytics/application/analytics-reports.service.ts` | Inspected (**CONFIRMED FACT**) |

---

## 2. Evidence-Based Phase 2C vs. Shared Event Envelope Comparison

### 2.1 Shared Master Integration Standard (Target 8-Field Envelope)

**CONFIRMED FACT** (`TeaLeaf_Master_Integration_Standard.pdf`, Section 12 — *Event contracts and delivery*, p. 13):
- Lists exactly **8** top-level fields:
  1. `eventId`
  2. `eventType`
  3. `eventVersion`
  4. `occurredAt`
  5. `correlationId`
  6. `aggregateId`
  7. `aggregateVersion`
  8. `payload`
- Note in Master Standard p. 13: *"Adopt exact shared architecture envelope after source verification... Identity earlier example differs; reconcile rather than create another envelope."*
- Per audit requirements, `estateId` and changed values belong inside `payload`; no additional custom event envelope or mandatory top-level fields should be introduced.

### 2.2 Phase 2C Implementation (Current 11-Field Envelope)

**CONFIRMED FACT** (`src/analytics/application/durable-event-inbox.ts:8-20, 102-114, 216-229`):
- `EnvelopeRecord` requires **11 mandatory top-level fields**, enforced by `REQUIRED_ENVELOPE_KEYS` and exact key-count checking (`ownKeys.length !== REQUIRED_ENVELOPE_KEYS.length` at line 221):
  - **8 shared fields:** `eventId`, `eventType`, `eventVersion`, `occurredAt`, `correlationId`, `aggregateId`, `aggregateVersion`, `payload`
  - **3 extra mandatory top-level fields:** `producerId`, `aggregateType`, `previousAggregateVersion`
- **Direct compatibility impact:** Passing a conforming 8-field Master Standard envelope to `validateEnvelope()` returns `{ ok: false, reason: 'Envelope keys do not match required schema.' }` (`durable-event-inbox.ts:221-223`), and `InMemoryDurableEventInbox.ingest()` returns `outcome: 'invalid-envelope'` (`in-memory-durable-event-inbox.ts:86-95`).

### 2.3 Contrast with Earlier Synthetic Capture Prototype

**CONFIRMED FACT** (`src/analytics/application/synthetic-capture-ingestion.ts:33-40, 67-96`):
- The earlier prototype already conformed to the **exact 8 top-level fields** (`envelopeFields`, lines 33–36).
- Producer trust was passed **out-of-band** as the first parameter to `parse(producer, raw)` / `ingest(producer, raw)` (`lines 67-69, 118`), rather than embedded inside the event JSON.
- `previousAggregateVersion`, `estateId`, and `divisionId` were placed inside `payload` (`payloadFields`, lines 37–40).
- Note: `synthetic-capture-ingestion.ts` enforces a `4096`-byte ceiling (line 5), whereas Phase 2C enforces `ENVELOPE_MAX_BYTES = 16384` (`durable-event-inbox.ts:116`).

### 2.4 Component-by-Component Comparison Table

| Phase 2C Artifact | Exact Reference | Current Behavior (11-field) | Conflict with 8-field Shared Envelope |
| --- | --- | --- | --- |
| `EnvelopeRecord` | `src/analytics/application/durable-event-inbox.ts:8-20` | Declares `producerId`, `aggregateType`, `previousAggregateVersion` as required top-level properties. | **Incompatible** — adds 3 non-standard top-level fields. |
| `ValidatedEnvelope` | `src/analytics/application/durable-event-inbox.ts:22-26` | Extends `EnvelopeRecord<TPayload>`, adding `fingerprint` and `canonicalPayload`. | **Inherits incompatibility** from `EnvelopeRecord`. |
| `validateEnvelope()` | `src/analytics/application/durable-event-inbox.ts:216-322` | Exact 11-key check (`ownKeys.length !== REQUIRED_ENVELOPE_KEYS.length`, line 221); validates `producerId` (line 244), `aggregateType` (line 248), `previousAggregateVersion` (lines 257–266); byte-length array includes all 11 fields (lines 292–311). | **Rejects every 8-field envelope** as `invalid-envelope`. |
| `canonicalizeJson()` | `src/analytics/application/durable-event-inbox.ts:153-189` | Recursive deterministic JSON serializer sorting plain-object keys lexicographically; rejects circular refs, `undefined`, functions, symbols, and non-finite numbers. | **Fully compatible** — schema-agnostic and reusable as-is. |
| `computeEnvelopeFingerprint()` | `src/analytics/application/durable-event-inbox.ts:191-210` | Hashes a JSON array containing all 10 scalar fields (including `producerId` at line 197, `aggregateType` at line 201, `previousAggregateVersion` at line 204) plus `canonicalPayload`. | **Requires revision** — hash input depends on the 3 non-standard top-level fields. |
| `InMemoryDurableEventInbox` | `src/analytics/infrastructure/in-memory-durable-event-inbox.ts:19-33, 107-266` | Uses `producerId` in `eventKey`, `aggregateKey`, `watermarkKey`; uses `aggregateType` in `aggregateKey` and `watermarkCursor` (line 251); uses `previousAggregateVersion` in gap detection (`isInitialEvent`/`isExpectedNext`, lines 187–194). | **Depends on all 3 extra fields** being supplied from somewhere (wire or out-of-band context). |
| PostgreSQL Proposal | `docs/analytics-ingestion-postgresql-proposal.md:20-69` | `event_inbox` has `producer_id`, `aggregate_type`, `previous_aggregate_version` columns; PK `(producer_id, event_id)` (line 35); `UNIQUE (producer_id, aggregate_type, aggregate_id, aggregate_version)` (line 36); `aggregate_versions` PK `(producer_id, aggregate_type, aggregate_id)` (line 54); `source_watermarks` PK `(producer_id, dataset_id)` (line 67). | **Storage-layer coupling** — columns remain useful as transport/metadata columns, but cannot assume they arrive on the wire envelope. *(Also note existing Phase 2D finding: table-wide `event_inbox_aggregate_version_uq` should be a partial unique index `WHERE outcome = 'applied'`.)* |
| Unit Tests | `src/analytics/application/durable-event-inbox.spec.ts:10-25, 86-156` | `makeEnvelope()` constructs 11-field envelopes; invalid-envelope suite tests `previousAggregateVersion >= aggregateVersion` (line 94) and extra unknown key rejection (line 95); gap test (lines 118–149) relies on `previousAggregateVersion`; producer isolation test (lines 151–156) relies on `producerId`. | **Tests lock in 11-field wire shape.** |

### 2.5 Exact Dependencies on the Three Extra Fields

1. **`producerId`:**
   - Included in SHA-256 fingerprint (`durable-event-inbox.ts:197`).
   - Scopes deduplication (`eventKey`, `in-memory-durable-event-inbox.ts:19-21`), aggregate version tracking (`aggregateKey`, lines 23–29), and dataset watermarks (`watermarkKey`, lines 31–33).
   - Part of all three proposed PostgreSQL primary keys (`analytics-ingestion-postgresql-proposal.md:35, 54, 67`).
   - Note: Accepting `producerId` as an untrusted self-asserted field inside a wire payload is weaker than deriving it from authenticated transport/service identity (mTLS/broker auth) as recommended in `ANALYTICS_EVENT_INGESTION_DESIGN_v0.1-DRAFT.md:5`.
2. **`aggregateType`:**
   - Included in SHA-256 fingerprint (`durable-event-inbox.ts:201`).
   - Prevents ID collisions across distinct aggregate types inside `aggregateKey` (`in-memory-durable-event-inbox.ts:23-29`), `watermarkCursor` (line 251), and proposed PostgreSQL PK/unique constraints (`analytics-ingestion-postgresql-proposal.md:36, 54`).
3. **`previousAggregateVersion`:**
   - Validated to be `null` or a positive integer `< aggregateVersion` (`durable-event-inbox.ts:257-266`).
   - Included in SHA-256 fingerprint (`durable-event-inbox.ts:204`).
   - Drives predecessor verification and gap holding (`isInitialEvent` and `isExpectedNext`, `in-memory-durable-event-inbox.ts:187-194`).

### 2.6 Fingerprint & Idempotency Compatibility Assessment

- `canonicalizeJson()` (`durable-event-inbox.ts:153-189`) is already fully compatible with the 8-field envelope.
- `computeEnvelopeFingerprint()` and idempotency **can cleanly support the shared 8-field envelope** without weakening collision resistance or key-order invariance, provided:
  - The fingerprint hashes the canonical **8 wire fields** (or the 8 wire fields plus authenticated out-of-band `producerId` if per-producer `eventId` uniqueness is adopted).
  - Deduplication keys continue to bind `(producerId, eventId)` when `producerId` is derived from trusted transport metadata.

### 2.7 Decisions Requiring Team Confirmation

1. **Global vs. per-producer `eventId` uniqueness:** Is `eventId` guaranteed globally unique (e.g., UUID v4/v7) across all services, or only unique per authenticated producer?
2. **Version progression semantics:** Is `aggregateVersion` strictly sequential (`1, 2, 3, ...`, so predecessor is always `n - 1`), or can versions be sparse (requiring an optional `previousAggregateVersion` inside `payload`, as in `synthetic-capture-ingestion.ts:39`)?
3. **Out-of-band producer authentication:** How will the consumer verify producer identity (e.g., mTLS principal, signed headers, broker topic ACLs)?
4. **Canonical `eventType` → `aggregateType` mapping:** Will `aggregateType` be deterministically derived from an approved `eventType` registry (e.g., `capture.observation.*` → `observation`), or supplied by transport routing metadata?

### 2.8 Recommended Compatibility Approach (Design Only — Not Implemented)

1. **Split wire envelope from trusted ingestion context:**
   - Define `SharedEventEnvelope<TPayload = unknown>` containing **exactly** the 8 Master Standard fields.
   - Define an out-of-band `IngestionContext` (`producerId`, `aggregateType`, `datasetId`, and optional predecessor version or ordering mode: `'strict-sequential' | 'explicit-predecessor' | 'snapshot-latest'`).
2. **Keep `canonicalizeJson()` unchanged** and update fingerprinting to hash the canonical 8-field wire envelope.
3. **Align storage metadata cleanly:** Keep `producer_id` and `aggregate_type` as database columns populated from authenticated `IngestionContext`, not from untrusted wire JSON.
4. **Unify with the Phase 2D finding:** Convert `event_inbox_aggregate_version_uq` to a partial unique index `WHERE outcome = 'applied'` and make the future PostgreSQL inbox port async and transaction-handle aware (`(tx, event) => Promise<void>`).

---

## 3. Capture History/Detail Field Mapping

> **MISSING EVIDENCE NOTICE:** `Capture_P0_DTOs_draft6.md` is **not present** anywhere in `C:\Users\udith\Desktop\TeaLeaf-Microservices` (searched workspace root, `Team-Integration-Materials`, and draft documents). In accordance with strict safety rules, no draft 6 DTO fields, field types, nullability rules, or sample JSON payloads have been invented or reconstructed from memory.

### 3.1 Approval Boundaries (Confirmed from User Scope & Master Standard v0.9)

- Capture history/detail DTOs are **proposals only** (**PROPOSAL**).
- No real sample JSON is available (**MISSING EVIDENCE**).
- `ObservationSubmitted` (`capture.observation.submitted.v1` in Master Standard Section 12, p. 13) is expected, **but its event DTO is not confirmed** (**PROPOSAL**).
- Capture outbox and event publication (B4) are **not authorized** (**CONFIRMED FACT** per user instruction).
- No event schema, topic, or queue has been approved (`TeaLeaf_Master_Integration_Standard.pdf`, Section 12, p. 13).

### 3.2 Draft Capture Surface Mentioned in Master Standard v0.9 (Proposals Only)

From `TeaLeaf_Master_Integration_Standard.pdf` v0.9 (Sections 07, 11, 12, pp. 8, 12–13):
- **Draft HTTP routes:** `GET /api/v1/observations` (history/list) and `GET /api/v1/observations/{observationId}` (detail) — read permissions `capture.observation.read_own` or `capture.observation.read_scoped` (expert referral/case constraint pending).
- **Conceptual P0 fields mentioned (NOT final DTO names/types):** original `estateId` and `divisionId` pair, `capturedAt`, server `receivedAt`, `submittedAt`, `appliedAt`, `location`, catalogue references, `notes`, photo manifest, and server-allocated `OBS`, revision `1`, and `IMG` IDs.
- **Draft event rules (Section 12, p. 13):**
  - `capture.observation.submitted.v1` — only after complete revision 1.
  - `capture.revision.applied.v1` — for revision `>= 2` (P1).
  - Payload must contain **identifiers and approved minimal metadata only**; **no photo bytes, coordinates, notes, or signed URLs**.

### 3.3 Analytics Required Observation/Revision Fields (Confirmed from Source)

| Field / Concept | Analytics Source Reference | Purpose in Analytics | Capture Draft 6 Mapping Status |
| --- | --- | --- | --- |
| `observationId` / `id` | `analytics.models.ts:23`, `postgres-report-queries.ts:38`, `effective-revision.ts:6` | Primary observation identifier (opaque public ID). | **MISSING EVIDENCE** (`Capture_P0_DTOs_draft6.md` absent) |
| `estateId` | `effective-revision.ts:10`, `synthetic-capture-ingestion.ts:39` | Exact `(estateId, divisionId)` scope & estate rollups. | Mentioned conceptually in Master Standard p. 8; exact DTO field **NOT VERIFIED** |
| `divisionId` | `analytics.models.ts:24`, `postgres-report-queries.ts:38`, `effective-revision.ts:11` | Exact `(estateId, divisionId)` scope & division rollups. | Mentioned conceptually in Master Standard p. 8; exact DTO field **NOT VERIFIED** |
| `capturedAt` / `observedOn` | `analytics.models.ts:26`, `analytics.repository.ts:88`, `postgres-report-queries.ts:38` | Current reporting time basis (`Asia/Colombo` date). | Mentioned conceptually in Master Standard pp. 8, 12; exact DTO field **NOT VERIFIED** |
| `submittedAt` | Master Standard p. 12 & user prompt (Capture cursor ordering) | Submission timestamp owned by Capture. | **NOT currently stored** in `OBSERVATIONS_SQL` (`postgres-report-queries.ts:37-40`) |
| `receivedAt` | Master Standard p. 12 | Server receipt timestamp owned by Capture. | **NOT currently stored** in Analytics `Observation` / `OBSERVATIONS_SQL` |
| `appliedAt` | `effective-revision.ts:13`, Master Standard p. 12 | Effective revision application timestamp. | Synthetic-only; no live Capture revision table (`ANALYTICS_INTEGRATION_SPECIFICATION_v0.1-DRAFT.md:77`) |
| `revisionId`, `revisionNumber`, `previousRevisionId` | `effective-revision.ts:7-9`, `synthetic-capture-ingestion.ts:38` | Effective-revision lineage (`OBS` + revision number). | **MISSING EVIDENCE** (`Capture_P0_DTOs_draft6.md` absent) |
| `suspectedDiseaseId` (nullable) | `analytics.repository.ts:87`, `postgres-report-queries.ts:38`, `effective-revision.ts:14` | Suspected disease metrics & `suspected-vs-confirmed`. | Catalogue contract pending (Master Standard Section 10, p. 11) |
| `reportable` (boolean) | `postgres-report-queries.ts:47` | Filters reportable observations into analytics populations. | **NOT established** in Master Standard or Capture draft reference |
| `status` (`ObservationReviewStatus`) | `analytics.models.ts:2-9, 25`, `postgres-report-queries.ts:39, 41-46` | Owned by **Review**, not Capture (joined from `observation_review_history`). | Owned by Review (Master Standard Section 09, p. 10) |
| Photo bytes, GPS, notes, signed URLs | Master Standard Section 12, p. 13 | Explicitly **excluded** from Analytics event payloads. | Must NOT be added to Analytics event projections |

### 3.4 Consumer-Independent Design Feasibility

**CONFIRMED ASSESSMENT:** **YES.** Analytics can safely prepare a consumer-independent ingestion foundation—separating the 8-field `SharedEventEnvelope` from out-of-band `IngestionContext`, adding a re-entrancy guard, introducing an async transaction-scoped port signature, and refining the PostgreSQL DDL proposal—**without** assuming or hardcoding any `ObservationSubmitted` payload shape or implementing a Capture consumer.

---

## 4. Missing or Unconfirmed Contract Fields

| Domain | Missing / Unconfirmed Item | Status | Owner / Clarification Needed |
| --- | --- | --- | --- |
| **Capture** | `Capture_P0_DTOs_draft6.md` (observation history DTO, detail DTO, conditional cursor format, sample JSON) | **MISSING EVIDENCE** | Capture owner (supply reference copy into repo) |
| **Capture** | `capture.observation.submitted.v1` and `capture.revision.applied.v1` payload schemas (B4 not authorized) | **PROPOSAL / UNAPPROVED** | Capture + Analytics + Architecture |
| **Capture** | `reportable` flag definition and ownership | **ASSUMPTION / OPEN QUESTION** | Capture + Analytics (confirm whether all finalized P0 observations are reportable) |
| **Capture** | `submittedAt` vs. `capturedAt` vs. `appliedAt` authoritative reporting time basis | **OPEN QUESTION** | Capture + Analytics (Master Standard p. 12 distinguishes all 3; Analytics currently uses `capturedAt`) |
| **Capture / Cases** | `suspectedDiseaseId` nullability, catalogue version linkage, and deprecated-entry handling | **OPEN QUESTION** | Cases (catalogue owner) + Capture |
| **Shared Events** | `previousAggregateVersion` availability (payload vs. strict `+1` versioning) | **OPEN QUESTION** | All service owners |
| **Shared Events** | Global vs. per-producer `eventId` uniqueness & `eventType` → `aggregateType` registry | **OPEN QUESTION** | Architecture / all service owners |
| **Review** | Correction approval vs. Capture application correlation fields and history disclosure rules | **OPEN QUESTION** | Review + Capture owners (Master Standard Sections 09, 11) |
| **Cases** | REST DTOs, event DTOs, Case status taxonomy, referral-to-case cardinality, diagnosis invalidation/precedence | **MISSING EVIDENCE / UNAPPROVED** | Cases owner (see Section 6) |
| **Identity** | RS256/JWKS contract, `POST /api/v2/internal/authorization/evaluate`, public `USR` subject, Analytics permission literals | **UNAPPROVED** | Identity + Gateway owners (see Section 6) |

---

## 5. Pagination Comparison

### 5.1 Current Analytics Pagination Behavior (Source-Verified)

**CONFIRMED FACT:** Analytics **does NOT use `page/limit` (`page`, `total`, `totalPages`) pagination** on its implemented HTTP endpoints. It already implements **HMAC-SHA256 signed opaque cursor pagination** on its two paged endpoints (`GET /api/v1/analytics/suspected-vs-confirmed` and `GET /api/v1/analytics/bottlenecks`).

*(Clarification: `page/limit` with `page`, `limit`, `total`, `totalPages` appeared only in earlier Analytics recommendations for upstream `GET /api/v1/cases`, not in Analytics' own reporting API.)*

Exact verified behavior:
- **Allowed parameters (`src/analytics/application/report-query.ts:61-62`):**
  - `'suspected-vs-confirmed': ['granularity', 'limit', 'cursor']`
  - `'bottlenecks': ['limit', 'cursor']`
- **Limits and validation (`src/analytics/application/report-query.ts:107, 136-138, 179-180`):**
  - Default `limit`: **`50`**
  - Accepted `limit` range: **`1` through `100`** (integer regex `/^\d{1,3}$/`)
  - Max `cursor` string length: **`2048` characters**
- **Cursor signing & response shape (`src/analytics/application/detail-reports.ts:20-51`):**
  - Process-local ephemeral key: `const cursorKey = randomBytes(32);` (line 20)
  - Token format: `<base64url(id)>.<base64url(hmac-sha256(cursorKey, JSON.stringify([binding, id])))>` (lines 27–32)
  - Response shape: `{ rows: T[], nextCursor: string | null }` (lines 44–50)
  - Invalid/expired/mismatched cursor returns HTTP `400 VALIDATION_ERROR` (lines 36–41)
- **Scope-before-paging & cursor binding (`src/analytics/application/analytics-reports.service.ts:50, 64-82`):**
  - Authorization scope is applied first inside `createReportContext(dataset, scope, query)` (line 50) **before** `paginate()` runs.
  - `binding` = `JSON.stringify([report, filters, scope, context.meta.snapshotId, dataset.cursorRevision])` (lines 72–78).
- **Stable ordering:**
  - `suspected-vs-confirmed` (`diagnoses`): `confirmedAt ASC, id ASC` (`detail-reports.ts:87-90`)
  - `bottlenecks` (`openQueue`): `capturedAt ASC, id ASC` (`detail-reports.ts:153-156`)
- **Non-paged previews (`detail-reports.ts:53-59`):** `awaitingDiagnosis` and `unlinkedReferrals` return `{ total, ids: ids.sort().slice(0, 100), truncated: ids.length > 100 }`.

### 5.2 Comparison Table: Analytics vs. Capture Draft Proposal vs. Review

| Dimension | Analytics (Implemented — **CONFIRMED FACT**) | Capture Proposal (Per User Prompt — **PROPOSAL**; draft 6 doc missing) | Review Local Reference (Master Standard p. 10 — **PROPOSAL**) |
| --- | --- | --- | --- |
| Pagination style | Opaque HMAC-SHA256 signed cursor (`cursor` / `nextCursor`) | Cursor-based pagination | Queue: `next_offset`; History: `next_after_version` |
| Default `limit` | `50` (`report-query.ts:136`) | `20` (conditional proposal) | Not specified in Master Standard |
| Maximum `limit` | `100` (`report-query.ts:137`) | `50` (conditional proposal) | Not specified in Master Standard |
| Stable ordering | `suspected-vs-confirmed`: `confirmedAt ASC, id ASC`; `bottlenecks`: `capturedAt ASC, id ASC` | `submittedAt DESC`, then `observationId` | Version-ordered history |
| Scope before paging | **YES** (`createReportContext` before `paginate`, `analytics-reports.service.ts:50`) | Required (authorization scope applied before paging) | Required (Master Standard p. 10) |
| Cursor durability | **Process-local ephemeral `randomBytes(32)`** (`detail-reports.ts:20`); invalidated on restart or across replicas | Not specified (pending `Capture_P0_DTOs_draft6.md`) | N/A |
| Tamper / context binding | Bound to `[report, filters, scope, snapshotId, cursorRevision]` | Not specified | N/A |

### 5.3 Ordering, Max Page-Size & Cross-Service Decisions Needed

1. **Maximum page-size & default alignment:** Decide whether each service keeps endpoint-specific limits (per Master Standard Section 14, p. 15: *"Define stable ordering and max page size per endpoint"*) or aligns on a shared default (`20` vs `50`) and cap (`50` vs `100`).
2. **Cursor durability across replicas/restarts:** Analytics' `randomBytes(32)` cursor key (`detail-reports.ts:20`) invalidates active cursors on process restart and fails in multi-instance deployments. Decide whether to configure a shared secret/key-rotation scheme or keep ephemeral single-instance cursors only for local practice.
3. **Snapshot / revision pinning:** Analytics pins `snapshotId` + `cursorRevision` (`analytics-reports.service.ts:76-77`); Capture's keyset ordering (`submittedAt DESC, observationId`) must clarify behavior when new rows arrive between pages.
4. **Sort direction & tie-breaker consistency:** Document `ASC` vs. `DESC` and exact deterministic tie-breakers per endpoint (note `observationId` tie-break direction is omitted in the prompt summary: confirm `DESC` vs `ASC`).

---

## 6. Cases and Identity Blockers

| Area | Blocker / Unresolved Dependency | Evidence / Source Reference | Impact on Analytics |
| --- | --- | --- | --- |
| **Cases REST & Event Contracts** | `cases-contract` and `GET /api/v1/cases` / `GET /api/v1/catalog/active` specifications are missing/unapproved. Draft event names only: `ExpertReviewRequested`, `ExpertCaseLinked`, `DiagnosisConfirmed`, `ExpertReferralConfirmed`. | `TeaLeaf_Master_Integration_Standard.pdf` Section 01 (p. 2), Section 10 (p. 11), Section 20 (p. 21). | Blocks `httpCasesAdapter.ts` and any live Cases event consumer. |
| **Case Status Taxonomy & Cardinality** | Phase 2B `analytics.models.ts:35-41` and DB constraint `cases_ck_2` use 3 statuses (`awaiting_diagnosis | diagnosed | closed`) and `1:1` referral-to-case (`UNIQUE(referral_id)`). Upstream Cases lifecycle and cardinality are not ratified. | `src/analytics/domain/analytics.models.ts:35-48`, `postgres-report-queries.ts:63-72`, Master Standard Section 10 (p. 11). | Blocks authoritative Case counts and referral linkage assumptions. |
| **Diagnosis Lifecycle & Precedence** | Multi-diagnosis precedence and invalidation semantics are unapproved. `selectBottleneckDiagnosis()` uses a **provisional** `confirmedAt DESC, id ASC` tie-breaker. | `src/analytics/application/detail-reports.ts:168-192`, `postgres-report-queries.ts:74-82`. | Bottleneck diagnosis selection cannot be treated as an approved business rule. |
| **Identity Token / JWKS & Auth v2** | Current Identity reported as HS256 / UUID `sub` / no JWKS. Target RS256, `GET /.well-known/jwks.json`, public `USR` subject, `POST /api/v2/internal/authorization/evaluate`, mTLS service auth, and Analytics permission literals (`analytics.report.read_scoped`, `analytics.estate.export_scoped`) are **all unapproved proposals**. | `TeaLeaf_Master_Integration_Standard.pdf` Sections 04–06 (pp. 5–7), `ANALYTICS_IDENTITY_REQUIREMENTS_v0.1-DRAFT.md:5-22`. | Blocks production JWT verification, exact-pair claim mapping, and revocation handling. |
| **Event Transport & Delivery Guarantees** | No broker/transport selected. Retry policy, dead-letter queue, retention windows, replay cursor API, and PostgreSQL version alignment (`17` per Master Standard vs. `18.7` local baseline) remain unapproved. | `TeaLeaf_Master_Integration_Standard.pdf` Sections 12 (p. 13), 15 (p. 16), 19 (p. 20); `docs/analytics-ingestion-postgresql-proposal.md:4, 123-129`. | Blocks live event subscriptions and production `analytics_ingestion` schema creation. |
| **Overdue Threshold & Freshness Policy** | Overdue (>7 days), calendar, start/stop rules, and correction-waiting treatment remain unapproved; `Estate Manager` is not yet an approved role name (`Reporting User` is existing). | `TeaLeaf_Master_Integration_Standard.pdf` Sections 05 (p. 6), 11 (p. 12), 19 (p. 20). | Blocks publishing official overdue SLA figures or finalizing freshness disclosure policy. |

---

## 7. Recommended Next Steps

### A. Safe Independent Analytics Work (No Upstream Contract Required — Design/Prep Only)
1. **Obtain missing reference document:** Request a read-only copy of `Capture_P0_DTOs_draft6.md` (and sample synthetic JSON if available) to complete Section 3 field-by-field mapping.
2. **Prepare an 8-field envelope alignment design:** Draft the split between `SharedEventEnvelope` (exact 8 Master Standard fields) and out-of-band `IngestionContext` (`producerId`, `aggregateType`, `datasetId`, ordering mode), reusing `canonicalizeJson()`.
3. **Document Phase 2C/2D technical hardening items for future approval:**
   - Add a re-entrancy guard to `InMemoryDurableEventInbox.ingest()`.
   - Design an async, transaction-context-passing port signature (`(tx, event) => Promise<void>`) so future PostgreSQL adapters commit projection + inbox + aggregate version + watermark atomically.
   - Plan updating `event_inbox_aggregate_version_uq` in `docs/analytics-ingestion-postgresql-proposal.md` to a partial unique index `WHERE outcome = 'applied'` and defining gap-retry payload storage/replay rules.
   - Plan externalizing/configuring cursor HMAC signing keys if multi-replica Analytics reads are targeted.
4. **Update Analytics metrics register** with clear separation of `capturedAt`, `submittedAt`, `receivedAt`, and `appliedAt` time-basis options pending owner sign-off.

### B. Work Blocked by Upstream Contract Decisions
1. Implementing an `ObservationSubmitted` (`capture.observation.submitted.v1`) consumer or Capture REST adapter (blocked on `Capture_P0_DTOs_draft6.md`, B4 authorization, and event payload/topic approval).
2. Implementing `httpCasesAdapter.ts`, finalizing `Case` status taxonomy / `1:1` vs `1:N` cardinality, and replacing provisional `selectBottleneckDiagnosis()` precedence (blocked on Cases team).
3. Wiring production Identity v2 / RS256 / JWKS / mTLS / exact-pair claim evaluation and Analytics permission literals (blocked on Identity & Gateway owners).
4. Selecting an event broker/transport, replay/DLQ policy, and resolving PostgreSQL `17` vs `18.7` alignment before creating any `analytics_ingestion` migration.

### C. Work Requiring Separate Explicit Approval
1. Modifying any Phase 2C application source file, test file, or `docs/analytics-ingestion-postgresql-proposal.md`.
2. Opening a new isolated hardening workspace (e.g., Phase 2E) to implement the 8-field envelope split or async inbox port.
3. Promoting changes from isolated Phase 2A/2B/2C workspaces into the primary `tealeaf-analytics-practice` repository.
4. Executing any PostgreSQL DDL, migration, or live database integration test.


---

## 8. Phase 1A Audit Supplement (2026-12-22)

This dated supplement extends the preserved Phase 1 report (Sections 1–7 above) with newly received Review team clarification, source-verified cursor pagination operational findings, re-verified Capture draft 6 evidence status, and an updated dependency register. **No Phase 1 content has been removed or rewritten.**

### 8.1 Review Integration Findings (Newly Added — Phase 1A)

**Confirmed Ownership Boundary** (per latest Review team clarification, consistent with `TeaLeaf_Master_Integration_Standard.pdf`, Section 10, p. 11):
- **Review** owns workflow decisions and referral identity.
- **Cases** owns Case linkage and confirmed diagnosis records.

**Proposed, Unfinalized Events (NOT finalized, NOT operational):**
- `ExpertReviewRequested` — produced by **Review** (proposed).
- `ExpertCaseLinked` — proposed **Cases** linkage event.
- `DiagnosisConfirmed` — proposed **Cases** diagnosis event.

All three event names represent **proposed contracts only**. None has an approved schema, topic/queue, delivery contract, or live producer/consumer authorization.

**Unresolved Reconciliation Points:**
1. Canonical linkage event name (confirming `ExpertCaseLinked` or an alternative agreed name).
2. Referral correlation rules and identifier format across Review and Cases.
3. Observation revision references (linking workflow/referral decisions to Capture's effective revision lineage).
4. Event delivery guarantees (ordering, retries, deduplication, replay, dead-letter handling).
5. Compatibility with the latest Cases REST, Event DTO, and OpenAPI contract drafts.

**Explicit Integration Guardrails:**
- **No live Analytics event subscription from Review is approved.**
- **Do NOT implement a Review event consumer.**
- **Wait for the Cases owner to share the latest contract drafts** before performing further Cases/Review contract mapping or adapter design.

### 8.2 Analytics Cursor Pagination Operational Finding (Source-Verified)

#### Verified Implementation Facts (CONFIRMED FACT — directly verified from source)
- **Paged endpoints:** `suspected-vs-confirmed` and `bottlenecks` (`src/analytics/application/report-query.ts:61-62`).
- **Default & maximum `limit`:** default `50`, accepted integer range `1` through `100` (`src/analytics/application/report-query.ts:136-138`).
- **Ordering:** deterministic `ASC` ordering — `confirmedAt ASC, id ASC` for `suspected-vs-confirmed` diagnoses (`src/analytics/application/detail-reports.ts:87-90`), and `capturedAt ASC, id ASC` for `bottlenecks` open queue (`src/analytics/application/detail-reports.ts:153-156`).
- **Signing mechanism & key initialization:** opaque cursor tokens are signed with HMAC-SHA256 using a **process-local ephemeral key** generated at module load time (`const cursorKey = randomBytes(32);` at `src/analytics/application/detail-reports.ts:20`; signature computed at `lines 28-32`). Unmatched/invalid tokens throw HTTP `400 VALIDATION_ERROR` (`'Invalid or expired report cursor.'`, `lines 36-41`).
- **Scope enforcement order:** authorization scope is applied **before** paging through `createReportContext(dataset, scope, query)` (`src/analytics/application/analytics-reports.service.ts:50`), and the cursor HMAC binding covers `[report, filters, scope, context.meta.snapshotId, dataset.cursorRevision]` (`lines 72-78`).

#### Operational Implications (Derived from Verified Implementation — Requires Operational Review)
- Because `cursorKey` is generated independently on each process start, **previously issued cursors may become invalid after a process restart**, returning HTTP `400 VALIDATION_ERROR` to clients paging through multi-page results.
- **Multiple application instances** generate distinct keys independently and **may not accept each other's cursors**, breaking pagination continuity behind a load balancer without sticky routing.
- If cursor continuity across restarts or horizontally scaled instances is required, an **approved shared key-management and rotation strategy** is required before production deployment.
- **No implementation change** was made to cursor signing, and **no persistent secrets** were introduced.

### 8.3 Capture Draft 6 Evidence Status (Preserved — Unavailable Locally)

Re-verification on 2026-12-22 confirmed that `Capture_P0_DTOs_draft6.md` **remains unavailable** in the audited workspace (`C:\Users\udith\Desktop\TeaLeaf-Microservices`, including `Team-Integration-Materials` and `Analytics-Phase-2C-Hardening-9aa92acd`).

- Exact field-level mapping for Capture observation history and detail DTOs **remains incomplete**.
- `Capture_P0_DTOs_draft6.md` was previously supplied for discussion, but is **not present locally in the audited workspace**.
- No draft 6 field names, types, nullability rules, or sample JSON have been invented or treated as approved.
- Capture event DTO (`ObservationSubmitted` / `capture.observation.submitted.v1`), outbox, and event publication (B4) remain **unapproved dependencies**.

### 8.4 Shared Event Envelope Recommendation (Retained — Design Recommendation Pending Approval)

The verified mismatch from Section 2 remains unchanged:
- **Master Integration Standard (proposal):** exactly **8** top-level fields: `eventId`, `eventType`, `eventVersion`, `occurredAt`, `correlationId`, `aggregateId`, `aggregateVersion`, `payload`.
- **Phase 2C implementation (`src/analytics/application/durable-event-inbox.ts:102-114, 221`):** currently enforces **11** mandatory top-level keys (adding `producerId`, `aggregateType`, `previousAggregateVersion`).

The Phase 1 recommendation to **separate the shared 8-field wire envelope from trusted out-of-band ingestion context** is retained strictly as a **design recommendation requiring formal approval**. Phase 2C implementation files remain unchanged.

### 8.5 Updated Dependency Register (Phase 1A)

| Dependency | Status |
| --- | --- |
| Shared 8-field envelope | Standard proposal; compatibility work pending |
| Capture ObservationSubmitted DTO | Not finalized |
| Capture B4 outbox/publication | Not authorized |
| Review ExpertReviewRequested | Proposed, not finalized |
| Cases ExpertCaseLinked | Proposed, not finalized |
| Cases DiagnosisConfirmed | Proposed, not finalized |
| Cases REST/Event DTO/OpenAPI | Awaiting latest owner drafts |
| Identity v2/JWKS contract | Awaiting approval |
| Event transport/delivery guarantees | Unselected/unconfirmed |
| Review-to-Analytics subscription | Not approved |
| Cursor signing-key lifecycle | Operational review required |

### 8.6 Phase 1A Summary & Closure

- **Updated Overall Verdict:** `PARTIALLY ALIGNED — BLOCKED ON MISSING & UNRATIFIED UPSTREAM CONTRACTS (UPDATED WITH REVIEW & CURSOR OPERATIONAL FINDINGS)`
- **Newly Confirmed Findings:**
  - Confirmed Review vs. Cases ownership split (Review: workflow decisions and referral identity; Cases: Case linkage and confirmed diagnosis records) and recorded `ExpertReviewRequested`, `ExpertCaseLinked`, and `DiagnosisConfirmed` as proposed, unfinalized events.
  - Explicitly documented that no live Review-to-Analytics subscription is approved and no Review event consumer should be implemented.
  - Separated source-verified cursor pagination implementation facts (`randomBytes(32)` at `detail-reports.ts:20`, default `50`/max `100`, `ASC` ordering, `createReportContext` scope-before-paging) from their operational restart/multi-instance implications.
  - Re-confirmed `Capture_P0_DTOs_draft6.md` remains absent locally; exact field-level Capture mapping remains incomplete.
- **Unresolved Dependencies:** All 11 items listed in Section 8.5 remain pending/proposed/unapproved; none has been converted into an approved requirement.
- **Recommended Next Steps:**
  1. Wait for the Cases owner to share the latest Cases REST, Event DTO, and OpenAPI drafts (and confirm reconciliation with Review's proposed events).
  2. Supply a local read-only copy of `Capture_P0_DTOs_draft6.md` to complete Section 3 field-level mapping.
  3. Seek design approval on the 8-field wire envelope vs. out-of-band ingestion context split before any Phase 2C/2E code changes.
  4. Conduct an operational review of the cursor HMAC signing-key lifecycle if cross-restart or multi-instance pagination continuity is required.
- **Explicit Statement:** **No implementation was performed** during Phase 1 or Phase 1A. No application source files, tests, PostgreSQL proposals, databases, dependencies, or Git repositories were modified.
