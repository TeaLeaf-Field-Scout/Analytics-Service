export const SNAPSHOT_SQL = `
 SELECT id, source_version, as_of, published_at, demo, schedule_frequency,
        schedule_local_time, schedule_timezone
 FROM analytics_reporting.report_snapshots
 ORDER BY published_at DESC, id DESC LIMIT 1
`;

export const DIVISIONS_SQL = `
 SELECT id, name, estate_id AS "estateId"
 FROM analytics_source.divisions
 WHERE ($1::text[] IS NULL OR estate_id = ANY($1))
   AND ($2::text[] IS NULL OR id = ANY($2))
 ORDER BY id
`;

export const EXACT_PAIR_DIVISIONS_SQL = `
 SELECT DISTINCT d.id, d.name, d.estate_id AS "estateId"
 FROM analytics_source.divisions d
 JOIN unnest($1::text[], $2::text[]) AS p(estate_id, division_id)
   ON d.estate_id = p.estate_id AND d.id = p.division_id
 ORDER BY d.id
`;

export const ESTATES_SQL = `
 SELECT id, name FROM analytics_source.estates
 WHERE ($1::text[] IS NULL OR id = ANY($1))
 ORDER BY id
`;

export const CATALOG_SQL = `
 SELECT DISTINCT ON (disease_id) disease_id AS id, display_name AS name
 FROM analytics_source.disease_versions
 WHERE effective_from <= $1 AND (effective_to IS NULL OR effective_to > $1)
 ORDER BY disease_id, effective_from DESC, version DESC
`;

export const OBSERVATIONS_SQL = `
 SELECT o.id, o.division_id AS "divisionId", o.captured_at, o.suspected_disease_id AS "suspectedDiseaseId",
        h.status,h.sequence_no,h.effective_at,h.correction_approval_pending
 FROM analytics_source.observations o
 LEFT JOIN LATERAL (
   SELECT rh.status,rh.sequence_no,rh.effective_at,rh.correction_approval_pending
   FROM analytics_source.observation_review_history rh
   WHERE rh.observation_id=o.id AND rh.effective_at <= $2
   ORDER BY rh.effective_at DESC, rh.sequence_no DESC LIMIT 1
 ) h ON true
 WHERE o.division_id = ANY($1::text[]) AND o.reportable AND o.captured_at <= $2
 AND ($3::date IS NULL
      OR (o.captured_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN $3::date AND $4::date
      OR EXISTS (
        SELECT FROM analytics_source.expert_referrals r
        JOIN analytics_source.cases c ON c.referral_id=r.id
        JOIN analytics_source.diagnoses d ON d.case_id=c.id
        WHERE r.observation_id=o.id AND r.referred_at <= $2
          AND (r.withdrawn_at IS NULL OR r.withdrawn_at > $2)
          AND c.linked_at <= $2 AND d.confirmed_at <= $2
          AND (d.invalidated_at IS NULL OR d.invalidated_at > $2)
          AND (d.confirmed_at AT TIME ZONE 'Asia/Colombo')::date BETWEEN $3::date AND $4::date
      ))
 ORDER BY o.id
`;

export const REFERRALS_SQL = `
 SELECT r.id,r.observation_id AS "observationId",r.referred_at,
        c.id AS "caseId",c.linked_at AS "caseLinkedAt",c.status AS "caseStatus",
        c.status = 'awaiting_diagnosis' AS "awaitingDiagnosis"
 FROM analytics_source.expert_referrals r
 LEFT JOIN analytics_source.cases c ON c.referral_id=r.id AND c.linked_at <= $2
 WHERE r.observation_id = ANY($1::text[]) AND r.referred_at <= $2
   AND (r.withdrawn_at IS NULL OR r.withdrawn_at > $2)
 ORDER BY r.id
`;

export const DIAGNOSES_SQL = `
 SELECT d.id,c.referral_id AS "referralId",d.case_id AS "caseId",
        d.disease_id AS "diseaseId",d.recorded_at,d.confirmed_at,d.invalidated_at
 FROM analytics_source.diagnoses d
 JOIN analytics_source.cases c ON c.id=d.case_id
 WHERE c.id = ANY($1::text[]) AND d.recorded_at <= $2
   AND (d.invalidated_at IS NULL OR d.invalidated_at > $2)
 ORDER BY d.id
`;

export const FRESHNESS_SQL = `
 SELECT d.id,d.name,d.frequency,s.updated_at,s.checked_at,s.expected_due_at
 FROM analytics_reporting.report_snapshot_datasets s
 JOIN analytics_reporting.report_datasets d ON d.id=s.dataset_id
 WHERE s.snapshot_id = $1
 ORDER BY s.updated_at DESC NULLS LAST, d.id
`;
