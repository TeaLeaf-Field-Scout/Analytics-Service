import { describe, expect, it, afterEach, vi } from 'vitest';
import { HealthController } from './health.controller.js';
import { protectedReportingIngress } from './analytics/presentation/protected-reporting-ingress.js';

describe('HealthController (AppModule only)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('returns ok fixture liveness and disabled-database readiness without secrets or DB dependencies', async () => {
    vi.stubEnv('ANALYTICS_DATA_SOURCE', 'fixture');
    vi.stubEnv('ANALYTICS_DB_ENABLED', 'false');
    const controller = new HealthController();

    expect(controller.health()).toEqual({
      status: 'ok',
      service: 'analytics',
      mode: 'fixture',
    });
    await expect(controller.ready()).resolves.toEqual({
      status: 'ok',
      service: 'analytics',
      mode: 'fixture',
      ready: true,
      dependencies: { database: 'disabled' },
    });
  });

  it('returns 200 ok when postgres dependency is required and healthy', async () => {
    vi.stubEnv('ANALYTICS_DATA_SOURCE', 'postgres');
    vi.stubEnv('ANALYTICS_DB_ENABLED', 'true');
    const status = vi.fn();
    const controller = new HealthController({ isReady: async () => true });

    expect(controller.health().mode).toBe('postgres');
    await expect(controller.ready({ status } as never)).resolves.toEqual({
      status: 'ok',
      service: 'analytics',
      mode: 'postgres',
      ready: true,
      dependencies: { database: 'ok' },
    });
    expect(status).not.toHaveBeenCalled();
  });

  it('returns 503 unavailable when postgres dependency is missing, unhealthy, or throws', async () => {
    vi.stubEnv('ANALYTICS_DATA_SOURCE', 'postgres');
    vi.stubEnv('ANALYTICS_DB_ENABLED', 'true');

    for (const probe of [
      undefined,
      { isReady: async () => false },
      {
        isReady: async () => {
          throw new Error('sensitive connection string redacted');
        },
      },
    ]) {
      const status = vi.fn();
      const controller = new HealthController(probe);
      const body = await controller.ready({ status } as never);
      expect(status).toHaveBeenCalledWith(503);
      expect(body).toEqual({
        status: 'unavailable',
        service: 'analytics',
        mode: 'postgres',
        ready: false,
        dependencies: { database: 'unavailable' },
      });
      expect(JSON.stringify(body)).not.toContain('sensitive');
    }
  });

  it('remains blocked (404) by protectedReportingIngress strict allowlist', () => {
    const gate = protectedReportingIngress(false);
    const next = vi.fn();
    const end = vi.fn();
    const res = { status: vi.fn(() => ({ end })) };

    for (const path of ['/health', '/ready', '/api/v1/health']) {
      gate({ method: 'GET', path } as never, res as never, next);
    }

    expect(next).not.toHaveBeenCalled();
    expect(res.status.mock.calls).toEqual([[404], [404], [404]]);
    expect(end).toHaveBeenCalledTimes(3);
  });
});
