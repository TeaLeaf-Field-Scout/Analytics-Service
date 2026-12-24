CREATE TABLE analytics_reporting.export_events (
  export_id uuid PRIMARY KEY,
  actor_kind text NOT NULL,
  actor_subject text,
  report_kind text NOT NULL,
  format text NOT NULL,
  event_kind text NOT NULL,
  applied_filters jsonb NOT NULL,
  effective_scope jsonb NOT NULL,
  snapshot_version text NOT NULL,
  report_as_of timestamptz NOT NULL,
  source_freshness_at timestamptz,
  generated_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  row_count integer NOT NULL,
  artifact_bytes integer NOT NULL,
  artifact_sha256 text NOT NULL,
  correlation_id text,
  CONSTRAINT export_actor_ck CHECK (actor_kind = 'synthetic' AND actor_subject IS NULL),
  CONSTRAINT export_kind_ck CHECK (report_kind = 'estate-overview'),
  CONSTRAINT export_format_ck CHECK (format IN ('pdf','xlsx')),
  CONSTRAINT export_event_ck CHECK (event_kind = 'ready_for_delivery'),
  CONSTRAINT export_filters_ck CHECK (
    jsonb_typeof(applied_filters) = 'object' AND octet_length(applied_filters::text) <= 2048
    AND applied_filters - ARRAY['estateId','divisionId','diseaseId','period','from','to','sort','direction'] = '{}'::jsonb
  ),
  CONSTRAINT export_scope_ck CHECK (
    jsonb_typeof(effective_scope) = 'object' AND octet_length(effective_scope::text) <= 2048
    AND effective_scope - ARRAY['estateIds','divisionIds'] = '{}'::jsonb
    AND effective_scope ? 'estateIds' AND jsonb_typeof(effective_scope->'estateIds') = 'array'
    AND (NOT (effective_scope ? 'divisionIds') OR jsonb_typeof(effective_scope->'divisionIds') = 'array')
  ),
  CONSTRAINT export_snapshot_ck CHECK (snapshot_version ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$'),
  CONSTRAINT export_time_ck CHECK (
    isfinite(report_as_of) AND isfinite(generated_at) AND isfinite(recorded_at)
    AND report_as_of <= generated_at
    AND (source_freshness_at IS NULL OR (isfinite(source_freshness_at) AND source_freshness_at <= generated_at))
  ),
  CONSTRAINT export_rows_ck CHECK (row_count >= 0),
  CONSTRAINT export_size_ck CHECK (artifact_bytes > 0),
  CONSTRAINT export_digest_ck CHECK (artifact_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT export_correlation_ck CHECK (correlation_id IS NULL OR correlation_id ~ '^[a-zA-Z0-9_-]{1,128}$')
);
CREATE INDEX export_events_recorded_at_ix ON analytics_reporting.export_events (recorded_at);
GRANT INSERT (export_id, actor_kind, actor_subject, report_kind, format, event_kind,
  applied_filters, effective_scope, snapshot_version, report_as_of, source_freshness_at,
  generated_at, row_count, artifact_bytes, artifact_sha256, correlation_id)
  ON analytics_reporting.export_events TO tealeaf_export_trial_writer;
