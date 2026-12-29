import { Controller, Get, Header, Inject, Optional, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';

export const DATABASE_READINESS_PROBE = Symbol('DATABASE_READINESS_PROBE');

export interface DatabaseReadinessProbe {
  isReady(): Promise<boolean>;
}

export interface HealthResponse {
  readonly status: 'ok';
  readonly service: 'analytics';
  readonly mode: 'fixture' | 'postgres';
}

export interface ReadyResponse {
  readonly status: 'ok' | 'unavailable';
  readonly service: 'analytics';
  readonly mode: 'fixture' | 'postgres';
  readonly ready: boolean;
  readonly dependencies: {
    readonly database: 'disabled' | 'ok' | 'unavailable';
  };
}

function runtimeMode(): 'fixture' | 'postgres' {
  return process.env.ANALYTICS_DATA_SOURCE === 'postgres' ? 'postgres' : 'fixture';
}

function databaseRequired(): boolean {
  return (
    process.env.ANALYTICS_DATA_SOURCE === 'postgres' &&
    process.env.ANALYTICS_DB_ENABLED === 'true'
  );
}

/**
 * Lightweight, unauthenticated read-only probes for AppModule orchestration.
 * Intentionally excluded from OpenAPI (exact path contract) and NOT registered
 * in ExactReportingModule / ExactDashboardModule protected allowlists.
 */
@ApiExcludeController()
@Controller()
export class HealthController {
  constructor(
    @Optional()
    @Inject(DATABASE_READINESS_PROBE)
    private readonly dbProbe?: DatabaseReadinessProbe,
  ) {}

  @Get(['health', 'api/v1/health'])
  @Header('Cache-Control', 'private, no-store')
  health(): HealthResponse {
    return {
      status: 'ok',
      service: 'analytics',
      mode: runtimeMode(),
    };
  }

  @Get('ready')
  @Header('Cache-Control', 'private, no-store')
  async ready(@Res({ passthrough: true }) res?: Response): Promise<ReadyResponse> {
    if (!databaseRequired()) {
      return {
        status: 'ok',
        service: 'analytics',
        mode: runtimeMode(),
        ready: true,
        dependencies: { database: 'disabled' },
      };
    }

    let ok = false;
    try {
      ok = this.dbProbe ? await this.dbProbe.isReady() : false;
    } catch {
      ok = false;
    }

    if (!ok) {
      res?.status(503);
      return {
        status: 'unavailable',
        service: 'analytics',
        mode: 'postgres',
        ready: false,
        dependencies: { database: 'unavailable' },
      };
    }

    return {
      status: 'ok',
      service: 'analytics',
      mode: 'postgres',
      ready: true,
      dependencies: { database: 'ok' },
    };
  }
}
