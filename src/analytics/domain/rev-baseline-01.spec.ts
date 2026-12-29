import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseReportQuery, ReportError } from '../application/report-query.js';
import { buildPracticeSeed, validateSeed } from '../../database/seed/practice-seed-data.js';
import { AGE_STATUSES } from './report-aggregates.js';
import { openStatus, REVIEW_STATUSES } from './reporting.js';
import {
  isCaptureQuarantineRecord,
  isReviewQuarantineRecord,
  QUARANTINE_CONTRACT_STATUS,
  type CaptureQuarantineRecord,
  type ReviewQuarantineRecord,
} from './quarantine.models.js';
import { reportReferrals } from '../infrastructure/report-records.fixture.js';

describe('Stage D — REV-BASELINE-01 5-status enum, nullable caseId & quarantine models', () => {
  it('restricts REVIEW_STATUSES and AGE_STATUSES strictly to the 5 authoritative statuses', () => {
    expect(REVIEW_STATUSES).toEqual([
      'submitted',
      'in_review',
      'verified',
      'flagged',
      'correction_requested',
    ]);
    expect(AGE_STATUSES).toEqual([
      'submitted',
      'in_review',
      'correction_requested',
      'flagged',
    ]);
    expect(openStatus('submitted')).toBe(true);
    expect(openStatus('in_review')).toBe(true);
    expect(openStatus('resubmitted')).toBe(false);
    expect(openStatus('referred')).toBe(false);
  });

  it('accepts all 5 authoritative statuses and rejects resubmitted/referred in parseReportQuery', () => {
    const parsed = parseReportQuery('filters', {
      statuses: 'submitted,in_review,verified,flagged,correction_requested',
    });
    expect(parsed.statuses).toEqual([...REVIEW_STATUSES]);

    for (const legacy of ['resubmitted', 'referred', 'submitted,resubmitted', 'flagged,referred']) {
      expect(() => parseReportQuery('filters', { statuses: legacy })).toThrow(ReportError);
    }
  });

  it('rejects resubmitted and referred in seed validation and enforces 5-status CHECK in 005 SQL', () => {
    const seed = buildPracticeSeed();
    expect(() => validateSeed(seed)).not.toThrow();

    for (const legacy of ['resubmitted', 'referred']) {
      const bad = structuredClone(seed);
      bad.observation_review_history[0].status = legacy;
      expect(() => validateSeed(bad)).toThrow('Invalid fixture review status.');
    }

    const sql = readFileSync(
      new URL('../../../scripts/sql-compat/005-review-status-baseline.sql', import.meta.url),
      'utf8',
    );
    expect(sql).toContain(
      "CHECK (status IN ('submitted', 'in_review', 'verified', 'flagged', 'correction_requested'))",
    );
  });

  it('preserves nullable caseId during referral initiation (REF-* before CASE-* linkage)', () => {
    const unlinked = reportReferrals.filter((row) => row.caseId === null);
    expect(unlinked.map((row) => row.id)).toEqual(['ref-05', 'ref-06']);
  });

  it('keeps Capture and Review quarantine state models strictly isolated and pending-contract', () => {
    const capture: CaptureQuarantineRecord = {
      family: 'capture-quarantine',
      owner: 'capture',
      observationId: 'OBS-100',
      revisionId: 'OBSR-100-1',
      quarantinedAt: '2026-10-20T08:00:00.000Z',
      reasonCode: null,
      state: 'pending_contract',
      contractStatus: QUARANTINE_CONTRACT_STATUS,
      reportingExclusionRule: 'pending-confirmation',
    };
    const review: ReviewQuarantineRecord = {
      family: 'review-quarantine',
      owner: 'review',
      observationId: 'OBS-100',
      referralId: null,
      quarantinedAt: '2026-10-20T09:00:00.000Z',
      reasonCode: null,
      state: 'pending_contract',
      contractStatus: QUARANTINE_CONTRACT_STATUS,
      reportingExclusionRule: 'pending-confirmation',
    };

    expect(isCaptureQuarantineRecord(capture)).toBe(true);
    expect(isReviewQuarantineRecord(capture)).toBe(false);
    expect(isReviewQuarantineRecord(review)).toBe(true);
    expect(isCaptureQuarantineRecord(review)).toBe(false);
    expect(isCaptureQuarantineRecord({ ...capture, owner: 'review' })).toBe(false);
  });
});
