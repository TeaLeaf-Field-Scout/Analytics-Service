import { createPublicKey, createVerify, type JsonWebKey, type KeyObject } from 'node:crypto';
import { ReportError } from '../application/report-query.js';

export interface JwksKeyEntry extends JsonWebKey {
  readonly kty: 'RSA';
  readonly kid: string;
  readonly n: string;
  readonly e: string;
  readonly use?: string;
  readonly alg?: string;
}

export interface JwksDocument {
  readonly keys: readonly unknown[];
}

export interface JwksRs256VerifierOptions {
  readonly issuer: string;
  readonly audience: string;
  readonly clockSkewSeconds?: number;
  readonly nowSeconds?: () => number;
  readonly jwksProvider: () => Promise<JwksDocument> | JwksDocument;
}

export interface VerifiedAccessToken {
  readonly sub: string;
  readonly role: string;
  readonly sid: string;
  readonly iss: string;
  readonly aud: string | readonly string[];
  readonly exp: number;
  readonly nbf: number;
  readonly kid: string;
}

const DEFAULT_CLOCK_SKEW_SECONDS = 30;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const SUBJECT_PATTERN = /^USR-[A-Za-z0-9_-]+$/;
const FORBIDDEN_HEADER_KEYS = ['jwk', 'jku', 'x5u', 'x5c'] as const;

function unauthorized(message: string): ReportError {
  return new ReportError(401, 'AUTHENTICATION_REQUIRED', message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function decodeBase64UrlJson(segment: string, label: string): Record<string, unknown> {
  if (!BASE64URL_PATTERN.test(segment)) {
    throw unauthorized(`Malformed JWT ${label} encoding.`);
  }
  let parsed: unknown;
  try {
    const raw = Buffer.from(segment, 'base64url').toString('utf8');
    parsed = JSON.parse(raw);
  } catch {
    throw unauthorized(`Malformed JWT ${label} payload.`);
  }
  if (!isPlainObject(parsed)) {
    throw unauthorized(`JWT ${label} must be a JSON object.`);
  }
  return parsed;
}

function decodeSignature(segment: string): Buffer {
  if (!BASE64URL_PATTERN.test(segment)) {
    throw unauthorized('Malformed JWT signature encoding.');
  }
  return Buffer.from(segment, 'base64url');
}

function parseRsaPublicKey(entry: unknown, expectedKid: string): KeyObject | undefined {
  if (!isPlainObject(entry)) return undefined;
  if (entry.kid !== expectedKid) return undefined;
  if (entry.kty !== 'RSA') return undefined;
  if (entry.use !== undefined && entry.use !== 'sig') return undefined;
  if (entry.alg !== undefined && entry.alg !== 'RS256') return undefined;
  if (!isNonEmptyString(entry.n) || !isNonEmptyString(entry.e)) return undefined;

  const jwk: JsonWebKey = {
    kty: 'RSA',
    n: entry.n,
    e: entry.e,
    ...(entry.alg === 'RS256' ? { alg: 'RS256' } : {}),
    ...(entry.use === 'sig' ? { use: 'sig' } : {}),
  };
  try {
    const key = createPublicKey({ key: jwk, format: 'jwk' });
    return key.asymmetricKeyType === 'rsa' ? key : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Contract-ready, isolated synthetic-mode RS256 JWKS verifier using node:crypto only.
 * Not wired into live production bootstrap. Fail-closed: every invalid token raises 401.
 */
export class JwksRs256Verifier {
  private readonly clockSkewSeconds: number;
  private readonly nowSeconds: () => number;

  constructor(private readonly options: JwksRs256VerifierOptions) {
    if (!isNonEmptyString(options.issuer) || !isNonEmptyString(options.audience)) {
      throw new RangeError('JWKS verifier requires non-empty issuer and audience.');
    }
    const skew = options.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS;
    if (!Number.isFinite(skew) || skew < 0 || skew > 120) {
      throw new RangeError('JWKS verifier clockSkewSeconds must be between 0 and 120.');
    }
    this.clockSkewSeconds = skew;
    this.nowSeconds = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  }

  async verifyBearerHeader(authorizationHeader: string | undefined): Promise<VerifiedAccessToken> {
    if (typeof authorizationHeader !== 'string') {
      throw unauthorized('Missing Authorization header.');
    }
    const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(
      authorizationHeader,
    );
    if (!match) {
      throw unauthorized('Authorization header must use Bearer JWT format.');
    }
    return this.verify(match[1]);
  }

  async verify(token: string): Promise<VerifiedAccessToken> {
    if (typeof token !== 'string' || token.length === 0) {
      throw unauthorized('Missing access token.');
    }
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
      throw unauthorized('Access token must have three JWT segments.');
    }
    const [headerB64, payloadB64, signatureB64] = parts;
    const header = decodeBase64UrlJson(headerB64, 'header');

    // Strict RS256 allowlist: reject HS256, none, RS384/512, ES*, and embedded key headers.
    if (header.alg !== 'RS256') {
      throw unauthorized('Unsupported JWT signing algorithm.');
    }
    for (const forbidden of FORBIDDEN_HEADER_KEYS) {
      if (forbidden in header) {
        throw unauthorized(`Embedded JWT header parameter "${forbidden}" is rejected.`);
      }
    }
    if (!isNonEmptyString(header.kid)) {
      throw unauthorized('JWT header must specify a non-empty kid.');
    }

    const jwks = await this.options.jwksProvider();
    if (!isPlainObject(jwks) || !Array.isArray(jwks.keys)) {
      throw unauthorized('JWKS document is unavailable or malformed.');
    }
    const matchingKey = jwks.keys
      .map((entry) => parseRsaPublicKey(entry, header.kid as string))
      .filter((key): key is KeyObject => key !== undefined);
    if (matchingKey.length !== 1) {
      throw unauthorized('JWT signing key identifier is unknown or ambiguous.');
    }

    const signature = decodeSignature(signatureB64);
    const verifier = createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`, 'ascii');
    verifier.end();
    if (!verifier.verify(matchingKey[0], signature)) {
      throw unauthorized('JWT signature verification failed.');
    }

    const payload = decodeBase64UrlJson(payloadB64, 'claims');
    if (payload.iss !== this.options.issuer) {
      throw unauthorized('JWT issuer does not match expected issuer.');
    }

    const aud = payload.aud;
    const audValid =
      aud === this.options.audience ||
      (Array.isArray(aud) &&
        aud.every((item) => isNonEmptyString(item)) &&
        aud.includes(this.options.audience));
    if (!audValid) {
      throw unauthorized('JWT audience does not match expected audience.');
    }

    const now = this.nowSeconds();
    if (!isFiniteNumber(payload.exp) || payload.exp <= now - this.clockSkewSeconds) {
      throw unauthorized('JWT token has expired.');
    }
    if (!isFiniteNumber(payload.nbf) || payload.nbf > now + this.clockSkewSeconds) {
      throw unauthorized('JWT token is not yet valid.');
    }

    if (typeof payload.sub !== 'string' || !SUBJECT_PATTERN.test(payload.sub)) {
      throw unauthorized('JWT subject claim is invalid.');
    }
    if (!isNonEmptyString(payload.role)) {
      throw unauthorized('JWT role claim is invalid.');
    }
    if (!isNonEmptyString(payload.sid)) {
      throw unauthorized('JWT session identifier claim is invalid.');
    }

    return Object.freeze({
      sub: payload.sub,
      role: payload.role,
      sid: payload.sid,
      iss: payload.iss,
      aud: Array.isArray(aud) ? Object.freeze([...(aud as string[])]) : (aud as string),
      exp: payload.exp,
      nbf: payload.nbf,
      kid: header.kid,
    });
  }
}
