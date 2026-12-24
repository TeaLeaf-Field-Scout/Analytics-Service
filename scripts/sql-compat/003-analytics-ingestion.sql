-- Phase 2F: Durable Analytics event inbox, aggregate version pointers, and watermarks.
-- NOT APPLIED automatically. Provision least-privilege roles separately before staging/production use.

CREATE SCHEMA IF NOT EXISTS analytics_ingestion;

CREATE TABLE IF NOT EXISTS analytics_ingestion.event_inbox (
  producer_id                text        NOT NULL CHECK (btrim(producer_id) <> ''),
  event_id                   text        NOT NULL CHECK (btrim(event_id) <> ''),
  event_type                 text        NOT NULL CHECK (btrim(event_type) <> ''),
  event_version              integer     NOT NULL CHECK (event_version > 0),
  aggregate_type             text        NOT NULL CHECK (btrim(aggregate_type) <> ''),
  aggregate_id               text        NOT NULL CHECK (btrim(aggregate_id) <> ''),
  aggregate_version          bigint      NOT NULL CHECK (aggregate_version > 0),
  previous_aggregate_version bigint      CHECK (
    previous_aggregate_version IS NULL
    OR (previous_aggregate_version > 0 AND previous_aggregate_version < aggregate_version)
  ),
  occurred_at                timestamptz NOT NULL,
  received_at                timestamptz NOT NULL DEFAULT now(),
  processed_at               timestamptz,
  correlation_id             text        NOT NULL CHECK (btrim(correlation_id) <> ''),
  payload_sha256             text        NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  outcome                    text        NOT NULL CHECK (
    outcome IN (
      'accepted',
      'applied',
      'duplicate',
      'conflict',
      'stale',
      'version-gap',
      'invalid-envelope',
      'failed'
    )
  ),
  CONSTRAINT event_inbox_pkey PRIMARY KEY (producer_id, event_id),
  CONSTRAINT event_inbox_aggregate_version_uq
    UNIQUE (producer_id, aggregate_type, aggregate_id, aggregate_version)
);

CREATE INDEX IF NOT EXISTS event_inbox_gap_ix
  ON analytics_ingestion.event_inbox (producer_id, aggregate_type, aggregate_id, aggregate_version)
  WHERE outcome = 'version-gap';

CREATE INDEX IF NOT EXISTS event_inbox_occurred_ix
  ON analytics_ingestion.event_inbox (producer_id, occurred_at, event_id);

CREATE TABLE IF NOT EXISTS analytics_ingestion.aggregate_versions (
  producer_id         text        NOT NULL CHECK (btrim(producer_id) <> ''),
  aggregate_type      text        NOT NULL CHECK (btrim(aggregate_type) <> ''),
  aggregate_id        text        NOT NULL CHECK (btrim(aggregate_id) <> ''),
  current_version     bigint      NOT NULL CHECK (current_version > 0),
  predecessor_version bigint      CHECK (
    predecessor_version IS NULL
    OR (predecessor_version > 0 AND predecessor_version < current_version)
  ),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT aggregate_versions_pkey PRIMARY KEY (producer_id, aggregate_type, aggregate_id)
);

CREATE TABLE IF NOT EXISTS analytics_ingestion.source_watermarks (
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
