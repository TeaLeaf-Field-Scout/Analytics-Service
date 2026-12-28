import { describe, expect, it, afterEach, vi } from 'vitest';
import { HealthController } from './health.controller.js';
import { protectedReportingIngress } from './analytics/presentation/protected-reporting-ingress.js';

describe('HealthController (AppModule only)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('returns ok fixture status without secrets or DB dependencies', () => {
    vi.stubEnv('ANALYTICS_DATA_SOURCE', 'fixture');
    const controller = new HealthController();

    expect(controller.health()).toEqual({
      status: 'ok',
      service: 'analytics',
      mode: 'fixture',
    });
    expect(controller.ready()).toEqual({
      status: 'ok',
      service: 'analytics',
      mode: 'fixture',
      ready: true,
    });
  });

  it('reports postgres mode when ANALYTICS_DATA_SOURCE=postgres', () => {
    vi.stubEnv('ANALYTICS_DATA_SOURCE', 'postgres');
    const controller = new HealthController();

    expect(controller.health().mode).toBe('postgres');
    expect(controller.ready().ready).toBe(true);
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
