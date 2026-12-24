# Proposed `analytics_ingestion` PostgreSQL Schema (DESIGN PROPOSAL ONLY)

> **Status:** **PROPOSAL PENDING ARCHITECTURE & TEAM APPROVAL.**
> **NOT APPLIED.** Do not execute this DDL, create migrations, or modify `001-practice-baseline.sql` until the Shared Integration Contract, event envelope, transport, PostgreSQL version alignment (`17` vs `18.7`), and migration gate are formally approved.

---

## 1. Purpose

Defines a dedicated `analytics_ingestion` schema separating durable event deduplication, aggregate ordering, and dataset watermarks from `analytics_source` and `analytics_reporting`. Mirrors the generic `DurableEventInboxPort` / `WatermarkStorePort` abstractions without assuming upstream Cases, Capture, or Identity event payloads.

---

## 2. Proposed Tables (Non-Executed DDL Sketch)

```sql
CREATE SCHEMA IF NOT EXISTS analytics_ingestion;

-- Durable idempotency & audit ledger for every validated incoming event.
CREATE TABLE analytics_ingestion.event_inbox (
  producer_id                text        NOT NULL CHECK (btrim(producer_id) <> ''),
  event_id                   text        NOT NULL CHECK (btrim(event_id) <> ''),
  event_type                 text        NOT NULL CHECK (btrim(event_type) <> ''),
  event_version              integer     NOT NULL CHECK (event_version > 0),
  aggregate_type             text        NOT NULL CHECK (btrim(aggregate_type) <> ''),
  aggregate_id               text        NOT NULL CHECK (btrim(aggregate_id) <> ''),
  aggregate_version          bigint      NOT NULL CHECK (aggregate_version > 0),
  previous_aggregate_version bigint      CHECK (previous_aggregate_version IS NULL OR (previous_aggregate_version > 0 AND previous_aggregate_version < aggregate_version)),
  occurred_at                timestamptz NOT NULL,
  received_at                timestamptz NOT NULL DEFAULT now(),
  processed_at               timestamptz,
  correlation_id             text        NOT NULL CHECK (btrim(correlation_id) <> ''),
  payload_sha256             text        NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  outcome                    text        NOT NULL CHECK (outcome IN ('accepted','applied','duplicate','conflict','stale','version-gap','invalid-envelope','failed')),
  CONSTRAINT event_inbox_pkey PRIMARY KEY (producer_id, event_id),
  CONSTRAINT event_inbox_aggregate_version_uq UNIQUE (producer_id, aggregate_type, aggregate_id, aggregate_version)
);

CREATE INDEX event_inbox_gap_ix
  ON analytics_ingestion.event_inbox (producer_id, aggregate_type, aggregate_id, aggregate_version)
  WHERE outcome = 'version-gap';

CREATE INDEX event_inbox_occurred_ix
  ON analytics_ingestion.event_inbox (producer_id, occurred_at, event_id);

-- Current applied monotonic version pointer per aggregate.
CREATE TABLE analytics_ingestion.aggregate_versions (
  producer_id         text        NOT NULL CHECK (btrim(producer_id) <> ''),
  aggregate_type      text        NOT NULL CHECK (btrim(aggregate_type) <> ''),
  aggregate_id        text        NOT NULL CHECK (btrim(aggregate_id) <> ''),
  current_version     bigint      NOT NULL CHECK (current_version > 0),
  predecessor_version bigint      CHECK (predecessor_version IS NULL OR (predecessor_version > 0 AND predecessor_version < current_version)),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT aggregate_versions_pkey PRIMARY KEY (producer_id, aggregate_type, aggregate_id)
);

-- Per-(producer, dataset) watermark and gap-hold tracking.
CREATE TABLE analytics_ingestion.source_watermarks (
  producer_id       text        NOT NULL CHECK (btrim(producer_id) <> ''),
  dataset_id        text        NOT NULL CHECK (btrim(dataset_id) <> ''),
  last_event_id     text,
  last_occurred_at  timestamptz,
  watermark_cursor  text,
  last_applied_at   timestamptz,
  gap_count         integer     NOT NULL DEFAULT 0 CHECK (gap_count >= 0),
  checked_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT source_watermarks_pkey PRIMARY KEY (producer_id, dataset_id)
);
```

---

## 3. Keys, Uniqueness & Integrity

- **Event ID uniqueness:** `PRIMARY KEY (producer_id, event_id)` guarantees idempotency per trusted producer without allowing cross-producer collisions.
- **Aggregate version uniqueness:** `UNIQUE (producer_id, aggregate_type, aggregate_id, aggregate_version)` prevents two distinct events from both applying the same aggregate version. *(Note: if future upstream contracts emit multiple events with the same `aggregate_version` — e.g., metadata + state — revisit before finalizing.)*
- **Fingerprint storage:** `payload_sha256` stores the canonical lowercase 64-char SHA-256 hex digest. Duplicate `event_id` with matching `payload_sha256` returns `duplicate` (or retries if prior outcome was `version-gap`). Duplicate `event_id` with differing `payload_sha256` returns `conflict` and **never** overwrites the original row.
- **Timestamps:** All instants use UTC `timestamptz`.

---

## 4. Processing State & Watermark Semantics

- `event_inbox.outcome` tracks explicit lifecycle states (`accepted`, `applied`, `duplicate`, `conflict`, `stale`, `version-gap`, `invalid-envelope`, `failed`).
- `source_watermarks.watermark_cursor` and `last_occurred_at` advance **only** when an event is successfully `applied`.
- When a `version-gap` occurs, the event is recorded with `processed_at = NULL`, `gap_count` increments, and the watermark **holds** (gaps are never silently skipped).
- Upon predecessor arrival, previously held `version-gap` rows can be retried in ascending `aggregate_version` order, decrementing `gap_count` to `0` once resolved.

---

## 5. Transaction Boundaries

Every event ingestion executes inside **one atomic `READ COMMITTED` / `REPEATABLE READ` PostgreSQL transaction**:

1. Acquire row-level lock on `aggregate_versions` (`SELECT ... FOR UPDATE`, or advisory lock on `(producer_id, aggregate_type, aggregate_id)` for initial event).
2. Lookup `(producer_id, event_id)` in `event_inbox` and verify `payload_sha256` fingerprint.
3. Validate `aggregate_version` and `previous_aggregate_version` against `aggregate_versions`.
4. If expected next: apply the approved projection mutation in `analytics_source`, upsert `event_inbox` (`outcome = 'applied'`), upsert `aggregate_versions`, and update `source_watermarks`.
5. Commit transaction. On any failure, roll back all writes so no partial state is visible.
6. Acknowledge message delivery on the approved event transport **only after commit**.

---

## 6. Least-Privilege Database Roles (Proposed)

| Role | Privileges | Purpose |
| --- | --- | --- |
| `tealeaf_analytics_migrator` | DDL on `analytics_ingestion`, `analytics_source`, `analytics_reporting` | Approved schema migrations only |
| `tealeaf_analytics_ingestion_writer` | `SELECT, INSERT, UPDATE` on `analytics_ingestion.*`; scoped projection write rights on approved `analytics_source` tables only; **no DDL, no DELETE** | Future live event ingestion worker |
| `tealeaf_analytics_runtime` | **Read-only (`SELECT`)** on `analytics_source`, `analytics_reporting`, and optionally `source_watermarks` | Reporting HTTP API (no writes to inbox or projections) |
| `tealeaf_export_trial_writer` | Existing `INSERT` on `analytics_reporting.export_events` only | Guarded export audit writer (kept isolated) |

---

## 7. Retention, Replay & Recovery Strategy

- **Retention (pending approval):** Retain applied/duplicate/stale inbox metadata per approved audit/replay window (e.g., matching upstream broker retention + safety buffer). Never purge unresolved `version-gap` or `conflict` records automatically.
- **Replay:** Rebuild projections into a staging schema/snapshot from an approved monotonic replay cursor or authoritative source snapshot using the exact same `payload_sha256`, uniqueness, and version-ordering checks, then atomically swap the published snapshot pointer.
- **Recovery:** Back up `analytics_ingestion` alongside `analytics_source` and `analytics_reporting` so inbox deduplication state and projection tables remain consistent after point-in-time recovery.

---

## 8. Open Upstream Decisions Required Before Any DDL Implementation

1. Ratified shared event envelope (field names, version semantics, `previousAggregateVersion` availability).
2. Selected event broker/transport and producer authentication mechanism (mTLS / signed envelopes).
3. Authoritative PostgreSQL version alignment (`17` per Master Standard vs. `18.7` local baseline).
4. Public business IDs vs. UUIDs for `aggregate_id` and `event_id`.
5. Retention durations, dead-letter handling, and replay/backfill API contract.
