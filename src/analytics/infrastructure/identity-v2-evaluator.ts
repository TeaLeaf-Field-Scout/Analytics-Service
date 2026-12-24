import {
  validateExactPairs,
  type AuthorizedPair,
  type PairCatalogue,
} from '../application/exact-pair-authorization.js';
import { ReportError } from '../application/report-query.js';
import type { VerifiedAccessToken } from './jwks-rs256-verifier.js';

export const IDENTITY_V2_EVALUATE_PATH = '/api/v2/internal/authorization/evaluate';
export const DEFAULT_IDENTITY_TIMEOUT_MS = 2000;

export interface IdentityV2EvaluatorOptions {
  readonly baseUrl: string;
  readonly timeoutMs?: number;
  readonly allowLoopbackHttp?: boolean;
  readonly fetchImpl?: typeof fetch;
}

export interface IdentityV2EvaluationRequest {
  readonly verifiedToken: VerifiedAccessToken;
  readonly bearerToken: string;
  readonly permission: string;
  readonly correlationId?: string;
  readonly catalogue: PairCatalogue;
}

export interface IdentityV2EvaluationResult {
  readonly actorId: string;
  readonly role: string;
  readonly sessionId: string;
  readonly permission: string;
  readonly pairs: readonly AuthorizedPair[];
}

function unavailable(message = 'Identity authorization evaluator is unavailable.'): ReportError {
  return new ReportError(503, 'ANALYTICS_UNAVAILABLE', message);
}

function forbidden(message = 'The requested reporting scope is unavailable.'): ReportError {
  return new ReportError(403, 'FORBIDDEN', message);
}

function unauthorized(message = 'A valid access token is required.'): ReportError {
  return new ReportError(401, 'AUTHENTICATION_REQUIRED', message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function normalizeBaseUrl(raw: string, allowLoopbackHttp: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new RangeError('Identity v2 baseUrl must be a valid URL.');
  }
  const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  if (parsed.protocol === 'https:') {
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  }
  if (parsed.protocol === 'http:' && allowLoopbackHttp && isLoopback) {
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  }
  throw new RangeError('Identity v2 baseUrl must use HTTPS (or explicit loopback HTTP in tests).');
}

/**
 * Contract-ready, isolated synthetic-mode Identity v2 authorization evaluator adapter.
 * Reuses `validateExactPairs` to prevent Cartesian leakage and fails closed (503/403).
 * Never trusts body `role`, `userId`, `actorId`, or `sub`.
 */
export class IdentityV2Evaluator {
  private readonly evaluateUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: IdentityV2EvaluatorOptions) {
    const base = normalizeBaseUrl(options.baseUrl, options.allowLoopbackHttp === true);
    this.evaluateUrl = `${base}${IDENTITY_V2_EVALUATE_PATH}`;
    const timeout = options.timeoutMs ?? DEFAULT_IDENTITY_TIMEOUT_MS;
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 10_000) {
      throw new RangeError('Identity v2 timeoutMs must be between 1 and 10000.');
    }
    this.timeoutMs = timeout;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async evaluate(request: IdentityV2EvaluationRequest): Promise<IdentityV2EvaluationResult> {
    if (!request.permission || request.permission.trim() !== request.permission) {
      throw unavailable('Invalid permission requested for authorization evaluation.');
    }
    if (!request.bearerToken || request.bearerToken.trim() !== request.bearerToken) {
      throw unauthorized();
    }

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: `Bearer ${request.bearerToken}`,
    };
    if (request.correlationId && request.correlationId.trim().length > 0) {
      headers['x-correlation-id'] = request.correlationId;
    }

    let response: Response;
    try {
      response = await this.fetchImpl(this.evaluateUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          permission: request.permission,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw unavailable();
    }

    if (response.status === 401) throw unauthorized();
    if (response.status === 403) throw forbidden();
    if (!response.ok) throw unavailable();

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw unavailable('Identity authorization response was not valid JSON.');
    }
    if (!isPlainObject(body)) {
      throw unavailable('Identity authorization response must be a JSON object.');
    }
    if (typeof body.allowed !== 'boolean') {
      throw unavailable('Identity authorization response is missing boolean allowed.');
    }
    if (!body.allowed) {
      throw forbidden();
    }

    // Never trust body role/userId/actorId/sub: identity strictly originates from verifiedToken.
    const pairs = validateExactPairs(body.pairs, request.catalogue);

    return Object.freeze({
      actorId: request.verifiedToken.sub,
      role: request.verifiedToken.role,
      sessionId: request.verifiedToken.sid,
      permission: request.permission,
      pairs,
    });
  }
}
