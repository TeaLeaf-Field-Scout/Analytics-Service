import { describe, expect, it, vi } from 'vitest';
import {
  ESTATE_EXPORT_PERMISSION,
  MAX_AUTHORIZED_PAIRS,
  REPORT_READ_PERMISSION,
  assertExactFilters,
  evaluateDashboardAuthority,
  validateExactPairs,
  type PairCatalogue,
} from './exact-pair-authorization.js';
import { ReportError } from './report-query.js';
import { IdentityV2Evaluator } from '../infrastructure/identity-v2-evaluator.js';

function makeCatalogue(count: number): PairCatalogue {
  const estates = Array.from({ length: Math.max(2, count) }, (_, i) => ({ id: `EST-${i + 1}` }));
  const divisions = Array.from({ length: Math.max(2, count) }, (_, i) => ({
    id: `DIV-${i + 1}`,
    estateId: `EST-${i + 1}`,
  }));
  return { estates, divisions };
}

function expectReportError(fn: () => unknown, status: number, code: string) {
  try {
    fn();
    expect.unreachable(`Expected ReportError(${status}, ${code})`);
  } catch (error) {
    expect(error).toBeInstanceOf(ReportError);
    const err = error as ReportError;
    expect(err.status).toBe(status);
    expect(err.code).toBe(code);
  }
}

describe('Exact-pair authorization (Stage B 100-pair pre-dedup cap)', () => {
  it('enforces MAX_AUTHORIZED_PAIRS === 100', () => {
    expect(MAX_AUTHORIZED_PAIRS).toBe(100);
  });

  it('rejects 0 pairs with 403 FORBIDDEN', () => {
    const catalogue = makeCatalogue(2);
    expectReportError(() => validateExactPairs([], catalogue), 403, 'FORBIDDEN');
  });

  it('allows 1 pair and 100 raw unique pairs', () => {
    const catalogue = makeCatalogue(101);
    const one = validateExactPairs([{ estateId: 'EST-1', divisionId: 'DIV-1' }], catalogue);
    expect(one).toEqual([{ estateId: 'EST-1', divisionId: 'DIV-1' }]);

    const hundredRaw = Array.from({ length: 100 }, (_, i) => ({
      estateId: `EST-${i + 1}`,
      divisionId: `DIV-${i + 1}`,
    }));
    const validated = validateExactPairs(hundredRaw, catalogue);
    expect(validated).toHaveLength(100);
  });

  it('rejects 101 raw unique pairs with 503 ANALYTICS_UNAVAILABLE', () => {
    const catalogue = makeCatalogue(101);
    const raw = Array.from({ length: 101 }, (_, i) => ({
      estateId: `EST-${i + 1}`,
      divisionId: `DIV-${i + 1}`,
    }));
    expectReportError(() => validateExactPairs(raw, catalogue), 503, 'ANALYTICS_UNAVAILABLE');
  });

  it('rejects 101 raw pairs containing duplicates even when unique count <= 100 (pre-dedup)', () => {
    const catalogue = makeCatalogue(5);
    const rawWithDupes = Array.from({ length: 101 }, () => ({
      estateId: 'EST-1',
      divisionId: 'DIV-1',
    }));
    expectReportError(
      () => validateExactPairs(rawWithDupes, catalogue),
      503,
      'ANALYTICS_UNAVAILABLE',
    );
  });

  it('rejects malformed responses and mismatched catalogue pairs with 503', () => {
    const catalogue = makeCatalogue(2);
    expectReportError(() => validateExactPairs('not-an-array', catalogue), 503, 'ANALYTICS_UNAVAILABLE');
    expectReportError(() => validateExactPairs([null], catalogue), 503, 'ANALYTICS_UNAVAILABLE');
    expectReportError(
      () => validateExactPairs([{ estateId: 'EST-1', divisionId: 'DIV-2' }], catalogue),
      503,
      'ANALYTICS_UNAVAILABLE',
    );
  });

  it('rejects cross-estate filter requests with 403 FORBIDDEN', () => {
    const catalogue = makeCatalogue(2);
    const allowed = validateExactPairs([{ estateId: 'EST-1', divisionId: 'DIV-1' }], catalogue);
    expectReportError(
      () =>
        assertExactFilters(allowed, {
          estateId: 'EST-2',
          divisionId: 'DIV-2',
          period: '30',
          granularity: 'auto',
          sort: 'name',
          direction: 'asc',
          statuses: [],
          measure: 'suspected',
          limit: 50,
        }),
      403,
      'FORBIDDEN',
    );
  });

  it('enforces 401 revoked/invalid session and 403 missing read or dual export permissions independent of scope', async () => {
    const catalogue = makeCatalogue(2);
    const validPairs = [{ estateId: 'EST-1', divisionId: 'DIV-1' }];
    const baseSession = {
      kind: 'synthetic-session',
      actorId: 'USR-9104',
      workspaceId: 'ws-1',
      sessionId: 'sid-1',
      revision: 'rev-1',
      expiresAt: Date.now() + 60_000,
      revoked: false,
      syntheticReportEnabled: true,
      syntheticExportEnabled: true,
      permissions: [REPORT_READ_PERMISSION],
      pairs: validPairs,
    };

    await expect(
      evaluateDashboardAuthority(
        { evaluate: async () => ({ ...baseSession, revoked: true }) },
        'tok',
        'read',
        () => catalogue,
      ),
    ).rejects.toMatchObject({ status: 401, code: 'AUTHENTICATION_REQUIRED' });

    await expect(
      evaluateDashboardAuthority(
        { evaluate: async () => ({ ...baseSession, permissions: [] }) },
        'tok',
        'read',
        () => catalogue,
      ),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    await expect(
      evaluateDashboardAuthority(
        { evaluate: async () => baseSession },
        'tok',
        'read',
        () => catalogue,
        'estate-export',
      ),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    const both = await evaluateDashboardAuthority(
      {
        evaluate: async () => ({
          ...baseSession,
          permissions: [REPORT_READ_PERMISSION, ESTATE_EXPORT_PERMISSION],
        }),
      },
      'tok',
      'read',
      () => catalogue,
      'estate-export',
    );
    expect(both.canExportEstate).toBe(true);
    expect(both.pairs).toEqual(validPairs);
  });

  it('IdentityV2Evaluator rejects 101 raw pairs containing duplicates with 503', async () => {
    const catalogue = makeCatalogue(2);
    const evaluator = new IdentityV2Evaluator({
      baseUrl: 'https://identity.synthetic.test',
      fetchImpl: vi.fn<typeof fetch>(async () =>
        new Response(
          JSON.stringify({
            allowed: true,
            pairs: Array.from({ length: 101 }, () => ({ estateId: 'EST-1', divisionId: 'DIV-1' })),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    });

    await expect(
      evaluator.evaluate({
        verifiedToken: Object.freeze({
          sub: 'USR-9104',
          role: 'REPORTING_USER',
          sid: 'SID-1',
          iss: 'https://identity.synthetic.test',
          aud: 'tealeaf-analytics',
          exp: 1_900_000_000,
          nbf: 1_700_000_000,
          kid: 'kid-1',
        }),
        bearerToken: 'synthetic.jwt.sig',
        permission: REPORT_READ_PERMISSION,
        catalogue,
      }),
    ).rejects.toMatchObject({ status: 503, code: 'ANALYTICS_UNAVAILABLE' });
  });
});
