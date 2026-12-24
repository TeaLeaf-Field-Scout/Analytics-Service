import { createHmac, createSign, generateKeyPairSync, type JsonWebKey } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  REPORT_READ_PERMISSION,
  type PairCatalogue,
} from '../application/exact-pair-authorization.js';
import { ReportError } from '../application/report-query.js';
import {
  IDENTITY_V2_EVALUATE_PATH,
  IdentityV2Evaluator,
} from './identity-v2-evaluator.js';
import { JwksRs256Verifier, type JwksDocument } from './jwks-rs256-verifier.js';

const ISSUER = 'https://identity.synthetic.tealeaf.test';
const AUDIENCE = 'tealeaf-analytics';
const FIXED_NOW = 1_800_000_000;

const CATALOGUE: PairCatalogue = {
  estates: [{ id: 'EST-1' }, { id: 'EST-2' }],
  divisions: [
    { id: 'DIV-1A', estateId: 'EST-1' },
    { id: 'DIV-1B', estateId: 'EST-1' },
    { id: 'DIV-2A', estateId: 'EST-2' },
  ],
};

function makeRsaKey(kid: string) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' }) as JsonWebKey;
  return {
    kid,
    publicKey,
    privateKey,
    jwk: {
      ...jwk,
      kty: 'RSA' as const,
      kid,
      use: 'sig',
      alg: 'RS256',
    },
  };
}

function encodePart(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function signRs256(
  header: Record<string, unknown>,
  claims: Record<string, unknown>,
  privateKeyPem: ReturnType<typeof makeRsaKey>['privateKey'],
): string {
  const headerB64 = encodePart(header);
  const payloadB64 = encodePart(claims);
  const signer = createSign('RSA-SHA256');
  signer.update(`${headerB64}.${payloadB64}`, 'ascii');
  signer.end();
  const signatureB64 = signer.sign(privateKeyPem).toString('base64url');
  return `${headerB64}.${payloadB64}.${signatureB64}`;
}

function baseClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: ISSUER,
    aud: AUDIENCE,
    sub: 'USR-9104',
    role: 'REPORTING_USER',
    sid: 'SID-abc-123',
    nbf: FIXED_NOW - 10,
    exp: FIXED_NOW + 300,
    ...overrides,
  };
}

async function expectReportError(promise: Promise<unknown>, status: number, code?: string) {
  try {
    await promise;
    expect.unreachable(`Expected ReportError(${status})`);
  } catch (error) {
    expect(error).toBeInstanceOf(ReportError);
    const reportError = error as ReportError;
    expect(reportError.status).toBe(status);
    if (code) expect(reportError.code).toBe(code);
  }
}

describe('JwksRs256Verifier (synthetic RSA-2048, isolated)', () => {
  const keyA = makeRsaKey('kid-synthetic-a');
  const keyB = makeRsaKey('kid-synthetic-b');
  const jwks: JwksDocument = { keys: [keyA.jwk, keyB.jwk] };

  const verifier = new JwksRs256Verifier({
    issuer: ISSUER,
    audience: AUDIENCE,
    nowSeconds: () => FIXED_NOW,
    jwksProvider: () => jwks,
  });

  it('accepts a valid RS256 Bearer token and freezes verified claims', async () => {
    const token = signRs256({ alg: 'RS256', typ: 'JWT', kid: keyA.kid }, baseClaims(), keyA.privateKey);
    const verified = await verifier.verifyBearerHeader(`Bearer ${token}`);

    expect(verified).toEqual({
      sub: 'USR-9104',
      role: 'REPORTING_USER',
      sid: 'SID-abc-123',
      iss: ISSUER,
      aud: AUDIENCE,
      nbf: FIXED_NOW - 10,
      exp: FIXED_NOW + 300,
      kid: keyA.kid,
    });
    expect(Object.isFrozen(verified)).toBe(true);
  });

  it('allows +/- 30s clock skew boundaries for exp and nbf', async () => {
    const token = signRs256(
      { alg: 'RS256', kid: keyA.kid },
      baseClaims({ exp: FIXED_NOW - 29, nbf: FIXED_NOW + 30 }),
      keyA.privateKey,
    );
    await expect(verifier.verify(token)).resolves.toMatchObject({ sub: 'USR-9104' });

    const expiredBeyondSkew = signRs256(
      { alg: 'RS256', kid: keyA.kid },
      baseClaims({ exp: FIXED_NOW - 30 }),
      keyA.privateKey,
    );
    await expectReportError(verifier.verify(expiredBeyondSkew), 401, 'AUTHENTICATION_REQUIRED');

    const futureBeyondSkew = signRs256(
      { alg: 'RS256', kid: keyA.kid },
      baseClaims({ nbf: FIXED_NOW + 31 }),
      keyA.privateKey,
    );
    await expectReportError(verifier.verify(futureBeyondSkew), 401, 'AUTHENTICATION_REQUIRED');
  });

  it('rejects HS256 / alg-confusion / none / unknown kid / embedded jwk with 401', async () => {
    const headerHs = encodePart({ alg: 'HS256', typ: 'JWT', kid: keyA.kid });
    const payload = encodePart(baseClaims());
    const hsSig = createHmac('sha256', JSON.stringify(keyA.jwk))
      .update(`${headerHs}.${payload}`)
      .digest('base64url');
    await expectReportError(verifier.verify(`${headerHs}.${payload}.${hsSig}`), 401);

    const noneHeader = encodePart({ alg: 'none', typ: 'JWT', kid: keyA.kid });
    await expectReportError(verifier.verify(`${noneHeader}.${payload}.sig`), 401);

    const unknownKid = signRs256({ alg: 'RS256', kid: 'kid-missing' }, baseClaims(), keyA.privateKey);
    await expectReportError(verifier.verify(unknownKid), 401);

    const embeddedJwk = signRs256(
      { alg: 'RS256', kid: keyA.kid, jwk: keyA.jwk },
      baseClaims(),
      keyA.privateKey,
    );
    await expectReportError(verifier.verify(embeddedJwk), 401);
  });

  it('rejects tampered signature, wrong issuer/audience, and invalid sub/role/sid with 401', async () => {
    const wrongKeySig = signRs256({ alg: 'RS256', kid: keyA.kid }, baseClaims(), keyB.privateKey);
    await expectReportError(verifier.verify(wrongKeySig), 401);

    const badIss = signRs256(
      { alg: 'RS256', kid: keyA.kid },
      baseClaims({ iss: 'https://evil.test' }),
      keyA.privateKey,
    );
    await expectReportError(verifier.verify(badIss), 401);

    const badAud = signRs256(
      { alg: 'RS256', kid: keyA.kid },
      baseClaims({ aud: 'other-service' }),
      keyA.privateKey,
    );
    await expectReportError(verifier.verify(badAud), 401);

    const badSub = signRs256(
      { alg: 'RS256', kid: keyA.kid },
      baseClaims({ sub: 'ADMIN-1' }),
      keyA.privateKey,
    );
    await expectReportError(verifier.verify(badSub), 401);

    const missingSid = signRs256(
      { alg: 'RS256', kid: keyA.kid },
      baseClaims({ sid: '' }),
      keyA.privateKey,
    );
    await expectReportError(verifier.verify(missingSid), 401);

    const missingRole = signRs256(
      { alg: 'RS256', kid: keyA.kid },
      baseClaims({ role: '  ' }),
      keyA.privateKey,
    );
    await expectReportError(verifier.verify(missingRole), 401);
  });
});

describe('IdentityV2Evaluator (mocked HTTP, fail-closed)', () => {
  const verifiedToken = Object.freeze({
    sub: 'USR-9104',
    role: 'REPORTING_USER',
    sid: 'SID-abc-123',
    iss: ISSUER,
    aud: AUDIENCE,
    nbf: FIXED_NOW - 10,
    exp: FIXED_NOW + 300,
    kid: 'kid-synthetic-a',
  });

  it('posts to /api/v2/internal/authorization/evaluate, validates exact pairs, and ignores body role/userId', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const targetUrl = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
      expect(targetUrl).toBe(`http://127.0.0.1:4999${IDENTITY_V2_EVALUATE_PATH}`);
      expect(init?.method).toBe('POST');
      const headers = new Headers(init?.headers);
      expect(headers.get('x-correlation-id')).toBe('COR-42');
      expect(headers.get('authorization')).toBe('Bearer synthetic.jwt.sig');
      return new Response(
        JSON.stringify({
          allowed: true,
          role: 'SPOOFED_ADMIN',
          userId: 'USR-0000',
          pairs: [
            { estateId: 'EST-2', divisionId: 'DIV-2A' },
            { estateId: 'EST-1', divisionId: 'DIV-1A' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const evaluator = new IdentityV2Evaluator({
      baseUrl: 'http://127.0.0.1:4999',
      allowLoopbackHttp: true,
      fetchImpl: fetchMock,
    });

    const result = await evaluator.evaluate({
      verifiedToken,
      bearerToken: 'synthetic.jwt.sig',
      permission: REPORT_READ_PERMISSION,
      correlationId: 'COR-42',
      catalogue: CATALOGUE,
    });

    expect(result.actorId).toBe('USR-9104');
    expect(result.role).toBe('REPORTING_USER');
    expect(result.sessionId).toBe('SID-abc-123');
    expect(result.pairs).toEqual([
      { estateId: 'EST-1', divisionId: 'DIV-1A' },
      { estateId: 'EST-2', divisionId: 'DIV-2A' },
    ]);
  });

  it('returns 403 for empty grants or allowed=false, and 503 for mismatched pairs, 5xx, or timeout', async () => {
    const emptyGrants = new IdentityV2Evaluator({
      baseUrl: 'https://identity.synthetic.test',
      fetchImpl: vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ allowed: true, pairs: [] }), { status: 200 })),
    });
    await expectReportError(
      emptyGrants.evaluate({
        verifiedToken,
        bearerToken: 'tok',
        permission: REPORT_READ_PERMISSION,
        catalogue: CATALOGUE,
      }),
      403,
      'FORBIDDEN',
    );

    const denied = new IdentityV2Evaluator({
      baseUrl: 'https://identity.synthetic.test',
      fetchImpl: vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ allowed: false, pairs: [] }), { status: 200 })),
    });
    await expectReportError(
      denied.evaluate({
        verifiedToken,
        bearerToken: 'tok',
        permission: REPORT_READ_PERMISSION,
        catalogue: CATALOGUE,
      }),
      403,
      'FORBIDDEN',
    );

    const crossEstate = new IdentityV2Evaluator({
      baseUrl: 'https://identity.synthetic.test',
      fetchImpl: vi.fn<typeof fetch>(
        async () =>
          new Response(
            JSON.stringify({ allowed: true, pairs: [{ estateId: 'EST-1', divisionId: 'DIV-2A' }] }),
            { status: 200 },
          ),
      ),
    });
    await expectReportError(
      crossEstate.evaluate({
        verifiedToken,
        bearerToken: 'tok',
        permission: REPORT_READ_PERMISSION,
        catalogue: CATALOGUE,
      }),
      503,
      'ANALYTICS_UNAVAILABLE',
    );

    const networkFail = new IdentityV2Evaluator({
      baseUrl: 'https://identity.synthetic.test',
      fetchImpl: vi.fn<typeof fetch>(async () => {
        throw new DOMException('The operation timed out.', 'TimeoutError');
      }),
    });
    await expectReportError(
      networkFail.evaluate({
        verifiedToken,
        bearerToken: 'tok',
        permission: REPORT_READ_PERMISSION,
        catalogue: CATALOGUE,
      }),
      503,
      'ANALYTICS_UNAVAILABLE',
    );
  });

  it('refuses non-HTTPS URLs unless explicit loopback HTTP is enabled', () => {
    expect(() => new IdentityV2Evaluator({ baseUrl: 'http://identity.prod.example' })).toThrow(RangeError);
    expect(() => new IdentityV2Evaluator({ baseUrl: 'http://127.0.0.1:4999' })).toThrow(RangeError);
    expect(
      () => new IdentityV2Evaluator({ baseUrl: 'http://identity.prod.example', allowLoopbackHttp: true }),
    ).toThrow(RangeError);
  });
});
