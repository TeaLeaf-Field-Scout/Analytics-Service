import { NotFoundException } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import {
  correlationIdMiddleware,
  createCorsMiddleware,
  createRateLimitMiddleware,
  resolveAllowedOrigins,
  resolveRateLimitConfig,
} from './correlation-id.middleware.js';
import { ReportErrorFilter } from './report-error.filter.js';

function mockReqRes(overrides: {
  method?: string;
  ip?: string;
  headers?: Record<string, string>;
}) {
  const headers = new Map<string, string>();
  const reqHeaders = new Map<string, string>(
    Object.entries(overrides.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );
  let statusCode = 200;
  let jsonBody: unknown;
  let ended = false;
  const req = {
    method: overrides.method ?? 'GET',
    ip: overrides.ip ?? '127.0.0.1',
    get: (name: string) => reqHeaders.get(name.toLowerCase()),
  } as unknown as Request;
  const res = {
    setHeader: (name: string, value: string) => {
      headers.set(name.toLowerCase(), value);
      return res;
    },
    getHeader: (name: string) => headers.get(name.toLowerCase()),
    status: (code: number) => {
      statusCode = code;
      return res;
    },
    json: (body: unknown) => {
      jsonBody = body;
      return res;
    },
    end: () => {
      ended = true;
      return res;
    },
  } as unknown as Response;
  return {
    req,
    res,
    headers,
    state: () => ({ statusCode, jsonBody, ended }),
  };
}

describe('Correlation ID, security headers, CORS, rate limiting, and global 404 filter', () => {
  it('propagates valid x-correlation-id and sets security headers on normal responses', () => {
    const { req, res, headers } = mockReqRes({ headers: { 'x-correlation-id': 'req-123_abc' } });
    const next = vi.fn();
    correlationIdMiddleware(req, res, next);
    expect(next).toHaveBeenCalledOnce();
    expect(headers.get('x-correlation-id')).toBe('req-123_abc');
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('x-frame-options')).toBe('DENY');
    expect(headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('replaces invalid x-correlation-id with a fresh UUID', () => {
    const { req, res, headers } = mockReqRes({ headers: { 'x-correlation-id': 'bad value!' } });
    correlationIdMiddleware(req, res, vi.fn());
    expect(headers.get('x-correlation-id')).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('validates CORS origins strictly and handles preflight allow/deny', () => {
    expect(() => resolveAllowedOrigins({ ANALYTICS_CORS_ORIGINS: '*' })).toThrow('wildcard');
    expect(() => resolveAllowedOrigins({ ANALYTICS_CORS_ORIGINS: 'ftp://example.com' })).toThrow('Invalid origin');
    const origins = resolveAllowedOrigins({ ANALYTICS_CORS_ORIGINS: 'https://app.tealeaf.example, http://127.0.0.1:5186' });
    expect(origins).toEqual(['https://app.tealeaf.example', 'http://127.0.0.1:5186']);

    const cors = createCorsMiddleware(origins);
    const allowed = mockReqRes({ method: 'OPTIONS', headers: { origin: 'https://app.tealeaf.example' } });
    cors(allowed.req, allowed.res, vi.fn());
    expect(allowed.state().statusCode).toBe(204);
    expect(allowed.state().ended).toBe(true);
    expect(allowed.headers.get('access-control-allow-origin')).toBe('https://app.tealeaf.example');

    const denied = mockReqRes({ method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
    cors(denied.req, denied.res, vi.fn());
    expect(denied.state().statusCode).toBe(403);
    expect(denied.state().jsonBody).toMatchObject({ error: { code: 'FORBIDDEN' } });
  });

  it('enforces bounded fixed-window rate limiting and returns 429 JSON envelope', () => {
    expect(resolveRateLimitConfig({})).toBeNull();
    expect(() => resolveRateLimitConfig({ ANALYTICS_RATE_LIMIT_MAX: '0' })).toThrow('positive integer');
    let clock = 1000;
    const limiter = createRateLimitMiddleware({ windowMs: 60_000, maxRequests: 2, now: () => clock });
    const next = vi.fn();

    limiter(mockReqRes({ ip: '10.0.0.1' }).req, mockReqRes({ ip: '10.0.0.1' }).res, next);
    limiter(mockReqRes({ ip: '10.0.0.1' }).req, mockReqRes({ ip: '10.0.0.1' }).res, next);
    const blocked = mockReqRes({ ip: '10.0.0.1' });
    limiter(blocked.req, blocked.res, next);

    expect(next).toHaveBeenCalledTimes(2);
    expect(blocked.state().statusCode).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('60');
    expect(blocked.state().jsonBody).toMatchObject({ error: { code: 'RATE_LIMIT_EXCEEDED' } });

    clock += 60_001;
    limiter(mockReqRes({ ip: '10.0.0.1' }).req, mockReqRes({ ip: '10.0.0.1' }).res, next);
    expect(next).toHaveBeenCalledTimes(3);
  });

  it('formats NestJS 404 HttpException using the standard error envelope with x-correlation-id', () => {
    const { req, res, headers, state } = mockReqRes({ headers: { 'x-correlation-id': 'missing-route-1' } });
    const host = {
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => res,
      }),
    } as unknown as ArgumentsHost;

    new ReportErrorFilter().catch(new NotFoundException('Cannot GET /nope'), host);
    expect(state().statusCode).toBe(404);
    expect(headers.get('x-correlation-id')).toBe('missing-route-1');
    expect(headers.get('cache-control')).toBe('private, no-store');
    expect(state().jsonBody).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'The requested resource was not found.',
        correlationId: 'missing-route-1',
      },
    });
  });
});
