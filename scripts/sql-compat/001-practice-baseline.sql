-- Reviewed Phase 5 baseline from frozen TypeORM v1. Role provisioning is separate.

CREATE TABLE analytics_identity.users (id text NOT NULL, active boolean NOT NULL, CONSTRAINT users_pkey PRIMARY KEY (id), CONSTRAINT users_ck_1 CHECK (btrim(id) <> ''));

CREATE TABLE analytics_source.estates (id text NOT NULL, name text NOT NULL, CONSTRAINT estates_pkey PRIMARY KEY (id), CONSTRAINT estates_ck_1 CHECK (btrim(id) <> ''), CONSTRAINT estates_ck_2 CHECK (btrim(name) <> ''));

CREATE TABLE analytics_source.divisions (id text NOT NULL, estate_id text NOT NULL, name text NOT NULL, CONSTRAINT divisions_pkey PRIMARY KEY (id), CONSTRAINT divisions_ck_1 CHECK (btrim(id) <> ''), CONSTRAINT divisions_ck_2 CHECK (btrim(name) <> ''), CONSTRAINT divisions_uq_1 UNIQUE (estate_id, id), CONSTRAINT divisions_fk_1 FOREIGN KEY (estate_id) REFERENCES analytics_source.estates (id) ON DELETE RESTRICT ON UPDATE RESTRICT);

CREATE TABLE analytics_identity.estate_access_grants (id text NOT NULL, user_id text NOT NULL, estate_id text NOT NULL, division_id text, starts_at timestamptz NOT NULL, ends_at timestamptz, revoked_at timestamptz, CONSTRAINT estate_access_grants_pkey PRIMARY KEY (id), CONSTRAINT estate_access_grants_ck_1 CHECK (btrim(id) <> ''), CONSTRAINT estate_access_grants_ck_2 CHECK (ends_at IS NULL OR ends_at > starts_at), CONSTRAINT estate_access_grants_fk_1 FOREIGN KEY (user_id) REFERENCES analytics_identity.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT, CONSTRAINT estate_access_grants_fk_2 FOREIGN KEY (estate_id) REFERENCES analytics_source.estates (id) ON DELETE RESTRICT ON UPDATE RESTRICT, CONSTRAINT estate_access_grants_fk_3 FOREIGN KEY (estate_id, division_id) REFERENCES analytics_source.divisions (estate_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT);

CREATE INDEX estate_access_grants_ix_1 ON analytics_identity.estate_access_grants (user_id, starts_at);

CREATE INDEX estate_access_grants_ix_2 ON analytics_identity.estate_access_grants (estate_id, division_id);

CREATE TABLE analytics_source.diseases (id text NOT NULL, code text NOT NULL, CONSTRAINT diseases_pkey PRIMARY KEY (id), CONSTRAINT diseases_ck_1 CHECK (btrim(id) <> ''), CONSTRAINT diseases_ck_2 CHECK (btrim(code) <> ''), CONSTRAINT diseases_uq_1 UNIQUE (code));

CREATE TABLE analytics_source.disease_versions (disease_id text NOT NULL, version integer NOT NULL, display_name text NOT NULL, effective_from timestamptz NOT NULL, effective_to timestamptz, active boolean NOT NULL, sort_order integer, CONSTRAINT disease_versions_pkey PRIMARY KEY (disease_id, version), CONSTRAINT disease_versions_ck_1 CHECK (btrim(disease_id) <> ''), CONSTRAINT disease_versions_ck_2 CHECK (version > 0 AND btrim(display_name) <> ''), CONSTRAINT disease_versions_ck_3 CHECK (effective_to IS NULL OR effective_to > effective_from), CONSTRAINT disease_versions_ck_4 CHECK (sort_order IS NULL OR sort_order >= 0), CONSTRAINT disease_versions_uq_1 UNIQUE (disease_id, effective_from), CONSTRAINT disease_versions_fk_1 FOREIGN KEY (disease_id) REFERENCES analytics_source.diseases (id) ON DELETE RESTRICT ON UPDATE RESTRICT);

CREATE TABLE analytics_source.observations (id text NOT NULL, division_id text NOT NULL, captured_at timestamptz NOT NULL, suspected_disease_id text, reportable boolean NOT NULL, CONSTRAINT observations_pkey PRIMARY KEY (id), CONSTRAINT observations_ck_1 CHECK (btrim(id) <> ''), CONSTRAINT observations_fk_1 FOREIGN KEY (division_id) REFERENCES analytics_source.divisions (id) ON DELETE RESTRICT ON UPDATE RESTRICT, CONSTRAINT observations_fk_2 FOREIGN KEY (suspected_disease_id) REFERENCES analytics_source.diseases (id) ON DELETE RESTRICT ON UPDATE RESTRICT);

CREATE INDEX observations_ix_1 ON analytics_source.observations (division_id, captured_at, id);

CREATE INDEX observations_ix_2 ON analytics_source.observations (suspected_disease_id);

CREATE TABLE analytics_source.observation_review_history (observation_id text NOT NULL, sequence_no integer NOT NULL, effective_at timestamptz NOT NULL, status text NOT NULL, correction_approval_pending boolean NOT NULL, CONSTRAINT observation_review_history_pkey PRIMARY KEY (observation_id, sequence_no), CONSTRAINT observation_review_history_ck_1 CHECK (btrim(observation_id) <> ''), CONSTRAINT observation_review_history_ck_2 CHECK (sequence_no > 0), CONSTRAINT observation_review_history_ck_3 CHECK (status IN ('submitted','resubmitted','in_review','verified','flagged','correction_requested','referred')), CONSTRAINT observation_review_history_fk_1 FOREIGN KEY (observation_id) REFERENCES analytics_source.observations (id) ON DELETE RESTRICT ON UPDATE RESTRICT);

CREATE INDEX observation_review_history_ix_1 ON analytics_source.observation_review_history (observation_id, effective_at, sequence_no);

CREATE TABLE analytics_source.expert_referrals (id text NOT NULL, observation_id text NOT NULL, referred_at timestamptz NOT NULL, withdrawn_at timestamptz, CONSTRAINT expert_referrals_pkey PRIMARY KEY (id), CONSTRAINT expert_referrals_ck_1 CHECK (btrim(id) <> ''), CONSTRAINT expert_referrals_ck_2 CHECK (withdrawn_at IS NULL OR withdrawn_at >= referred_at), CONSTRAINT expert_referrals_fk_1 FOREIGN KEY (observation_id) REFERENCES analytics_source.observations (id) ON DELETE RESTRICT ON UPDATE RESTRICT);

CREATE INDEX expert_referrals_ix_1 ON analytics_source.expert_referrals (observation_id, referred_at);

CREATE TABLE analytics_source.cases (id text NOT NULL, referral_id text NOT NULL, linked_at timestamptz NOT NULL, status text NOT NULL, CONSTRAINT cases_pkey PRIMARY KEY (id), CONSTRAINT cases_ck_1 CHECK (btrim(id) <> ''), CONSTRAINT cases_ck_2 CHECK (status IN ('awaiting_diagnosis','diagnosed','closed')), CONSTRAINT cases_uq_1 UNIQUE (referral_id), CONSTRAINT cases_fk_1 FOREIGN KEY (referral_id) REFERENCES analytics_source.expert_referrals (id) ON DELETE RESTRICT ON UPDATE RESTRICT);

CREATE TABLE analytics_source.diagnoses (id text NOT NULL, case_id text NOT NULL, disease_id text NOT NULL, recorded_at timestamptz NOT NULL, confirmed_at timestamptz, invalidated_at timestamptz, CONSTRAINT diagnoses_pkey PRIMARY KEY (id), CONSTRAINT diagnoses_ck_1 CHECK (btrim(id) <> ''), CONSTRAINT diagnoses_ck_2 CHECK (confirmed_at IS NULL OR confirmed_at >= recorded_at), CONSTRAINT diagnoses_ck_3 CHECK (invalidated_at IS NULL OR invalidated_at >= coalesce(confirmed_at, recorded_at)), CONSTRAINT diagnoses_fk_1 FOREIGN KEY (case_id) REFERENCES analytics_source.cases (id) ON DELETE RESTRICT ON UPDATE RESTRICT, CONSTRAINT diagnoses_fk_2 FOREIGN KEY (disease_id) REFERENCES analytics_source.diseases (id) ON DELETE RESTRICT ON UPDATE RESTRICT);

CREATE INDEX diagnoses_ix_1 ON analytics_source.diagnoses (confirmed_at, id);

CREATE INDEX diagnoses_ix_2 ON analytics_source.diagnoses (case_id, confirmed_at);

CREATE INDEX diagnoses_ix_3 ON analytics_source.diagnoses (disease_id);

CREATE TABLE analytics_reporting.report_datasets (id text NOT NULL, name text NOT NULL, frequency text, grace_minutes integer, CONSTRAINT report_datasets_pkey PRIMARY KEY (id), CONSTRAINT report_datasets_ck_1 CHECK (btrim(id) <> ''), CONSTRAINT report_datasets_ck_2 CHECK (btrim(name) <> ''), CONSTRAINT report_datasets_ck_3 CHECK (grace_minutes IS NULL OR grace_minutes >= 0));

CREATE TABLE analytics_reporting.report_snapshots (id text NOT NULL, source_version text NOT NULL, as_of timestamptz NOT NULL, published_at timestamptz NOT NULL, demo boolean NOT NULL, schedule_frequency text, schedule_local_time time, schedule_timezone text, retained_artifact_key text, retained_until timestamptz, CONSTRAINT report_snapshots_pkey PRIMARY KEY (id), CONSTRAINT report_snapshots_ck_1 CHECK (btrim(id) <> ''), CONSTRAINT report_snapshots_ck_2 CHECK (as_of <= published_at), CONSTRAINT report_snapshots_ck_3 CHECK (btrim(source_version) <> ''), CONSTRAINT report_snapshots_ck_4 CHECK ((schedule_frequency IS NULL AND schedule_local_time IS NULL AND schedule_timezone IS NULL) OR (schedule_frequency IS NOT NULL AND schedule_local_time IS NOT NULL AND schedule_timezone IS NOT NULL)), CONSTRAINT report_snapshots_ck_5 CHECK ((retained_artifact_key IS NULL AND retained_until IS NULL) OR (retained_artifact_key IS NOT NULL AND retained_until IS NOT NULL AND retained_until > published_at)), CONSTRAINT report_snapshots_uq_1 UNIQUE (source_version));

CREATE INDEX report_snapshots_ix_1 ON analytics_reporting.report_snapshots (published_at, id);

CREATE TABLE analytics_reporting.report_snapshot_datasets (snapshot_id text NOT NULL, dataset_id text NOT NULL, updated_at timestamptz, checked_at timestamptz, expected_due_at timestamptz, source_watermark text, CONSTRAINT report_snapshot_datasets_pkey PRIMARY KEY (snapshot_id, dataset_id), CONSTRAINT report_snapshot_datasets_ck_1 CHECK (btrim(snapshot_id) <> ''), CONSTRAINT report_snapshot_datasets_ck_2 CHECK (btrim(dataset_id) <> ''), CONSTRAINT report_snapshot_datasets_ck_3 CHECK (updated_at IS NULL OR checked_at IS NULL OR updated_at <= checked_at), CONSTRAINT report_snapshot_datasets_ck_4 CHECK (updated_at IS NULL OR expected_due_at IS NULL OR expected_due_at >= updated_at), CONSTRAINT report_snapshot_datasets_fk_1 FOREIGN KEY (snapshot_id) REFERENCES analytics_reporting.report_snapshots (id) ON DELETE RESTRICT ON UPDATE RESTRICT, CONSTRAINT report_snapshot_datasets_fk_2 FOREIGN KEY (dataset_id) REFERENCES analytics_reporting.report_datasets (id) ON DELETE RESTRICT ON UPDATE RESTRICT);

CREATE INDEX report_snapshot_datasets_ix_1 ON analytics_reporting.report_snapshot_datasets (dataset_id, snapshot_id);

GRANT USAGE ON SCHEMA analytics_source, analytics_reporting TO tealeaf_p5_reader;

GRANT SELECT ON TABLE analytics_source.estates, analytics_source.divisions, analytics_source.diseases, analytics_source.disease_versions, analytics_source.observations, analytics_source.observation_review_history, analytics_source.expert_referrals, analytics_source.cases, analytics_source.diagnoses, analytics_reporting.report_datasets, analytics_reporting.report_snapshots, analytics_reporting.report_snapshot_datasets TO tealeaf_p5_reader;
