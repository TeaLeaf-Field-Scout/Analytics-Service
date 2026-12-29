-- Stage D (REV-BASELINE-01): Forward migration aligning Review status constraint
-- to the 5 authoritative statuses: submitted, in_review, verified, flagged, correction_requested.
-- Do NOT edit 001-practice-baseline.sql, 002-export-events.sql, 003-analytics-ingestion.sql,
-- or 004-analytics-ingestion-writer-role.sql.
-- Apply ONLY in an approved database environment after backup.

BEGIN;

-- Normalize legacy lifecycle values into authoritative Review statuses:
-- - 'resubmitted' -> 'submitted' (resubmission lineage remains tracked via correction_approval_pending / Capture revisions)
-- - 'referred'    -> 'flagged'   (referral linkage remains tracked via analytics_source.expert_referrals)
UPDATE analytics_source.observation_review_history
SET status = 'submitted',
    correction_approval_pending = true
WHERE status = 'resubmitted';

UPDATE analytics_source.observation_review_history
SET status = 'flagged'
WHERE status = 'referred';

ALTER TABLE analytics_source.observation_review_history
  DROP CONSTRAINT IF EXISTS observation_review_history_ck_3;

ALTER TABLE analytics_source.observation_review_history
  ADD CONSTRAINT observation_review_history_ck_3
  CHECK (status IN ('submitted', 'in_review', 'verified', 'flagged', 'correction_requested'));

COMMIT;
