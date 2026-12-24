import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const CORRELATION_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export function resolveCorrelationId(headerValue: string | undefined): string {
  return headerValue && CORRELATION_ID_PATTERN.test(headerValue)
    ? headerValue
    : randomUUID();
}

/**
 * Sets `x-correlation-id` and baseline security headers on every response (200, 404, errors).
 */
export function correlationIdMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const correlationId = resolveCorrelationId(req.get('x-correlation-id'));
  res.setHeader('x-correlation-id', correlationId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
}

export function resolveAllowedOrigins(
  env: NodeJS.ProcessEnv = process.env,
): readonly string[] {
  const raw = env.ANALYTICS_CORS_ORIGINS;
  if (!raw || raw.trim().length === 0) return Object.freeze([]);
  const origins: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed === '*') {
      throw new Error('ANALYTICS_CORS_ORIGINS must not contain wildcard "*".');
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`Invalid origin in ANALYTICS_CORS_ORIGINS: ${trimmed}`);
    }
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.origin !== trimmed
    ) {
      throw new Error(`Invalid origin in ANALYTICS_CORS_ORIGINS: ${trimmed}`);
    }
    origins.push(parsed.origin);
  }
  return Object.freeze(origins);
}

export function createCorsMiddleware(allowedOrigins: readonly string[]) {
  const allowed = new Set(allowedOrigins);
  return (req: Request, res: Response, next: NextFunction): void => {
    const origin = req.get('origin');
    if (!origin) {
      next();
      return;
    }
    res.setHeader('Vary', 'Origin');
    if (!allowed.has(origin)) {
      if (req.method === 'OPTIONS') {
        const correlationId = resolveCorrelationId(
          String(res.getHeader('x-correlation-id') ?? req.get('x-correlation-id') ?? ''),
        );
        res
          .status(403)
          .setHeader('Cache-Control', 'private, no-store')
          .json({
            error: {
              code: 'FORBIDDEN',
              message: 'Origin is not allowed.',
              correlationId,
            },
          });
        return;
      }
      next();
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, x-correlation-id',
    );
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };
}

export interface RateLimitOptions {
  readonly windowMs: number;
  readonly maxRequests: number;
  readonly now?: () => number;
}

export function resolveRateLimitConfig(
  env: NodeJS.ProcessEnv = process.env,
): RateLimitOptions | null {
  const rawMax = env.ANALYTICS_RATE_LIMIT_MAX;
  if (rawMax === undefined || rawMax.trim().length === 0) return null;
  const maxRequests = Number(rawMax);
  if (!/^\d+$/.test(rawMax) || !Number.isSafeInteger(maxRequests) || maxRequests < 1) {
    throw new Error('ANALYTICS_RATE_LIMIT_MAX must be a positive integer.');
  }
  const rawWindow = env.ANALYTICS_RATE_LIMIT_WINDOW_MS ?? '60000';
  const windowMs = Number(rawWindow);
  if (!/^\d+$/.test(rawWindow) || !Number.isSafeInteger(windowMs) || windowMs < 1000) {
    throw new Error('ANALYTICS_RATE_LIMIT_WINDOW_MS must be an integer >= 1000.');
  }
  return { windowMs, maxRequests };
}

export function createRateLimitMiddleware(options: RateLimitOptions) {
  const { windowMs, maxRequests, now = () => Date.now() } = options;
  const buckets = new Map<string, { count: number; resetAt: number }>();
  const maxBuckets = 10_000;

  return (req: Request, res: Response, next: NextFunction): void => {
    const current = now();
    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    let entry = buckets.get(key);
    if (!entry || current >= entry.resetAt) {
      if (buckets.size >= maxBuckets) {
        for (const [bucketKey, value] of buckets) {
          if (current >= value.resetAt) buckets.delete(bucketKey);
        }
        if (buckets.size >= maxBuckets) buckets.clear();
      }
      entry = { count: 0, resetAt: current + windowMs };
      buckets.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > maxRequests) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - current) / 1000));
      const correlationId = resolveCorrelationId(
        String(res.getHeader('x-correlation-id') ?? req.get('x-correlation-id') ?? ''),
      );
      res
        .status(429)
        .setHeader('Retry-After', String(retryAfter))
        .setHeader('Cache-Control', 'private, no-store')
        .setHeader('x-correlation-id', correlationId)
        .json({
          error: {
            code: 'RATE_LIMIT_EXCEEDED',
            message: 'Too many requests. Please try again later.',
            correlationId,
          },
        });
      return;
    }
    next();
  };
}
