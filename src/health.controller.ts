import { Controller, Get, Header } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';

export interface HealthResponse {
  readonly status: 'ok';
  readonly service: 'analytics';
  readonly mode: 'fixture' | 'postgres';
}

export interface ReadyResponse extends HealthResponse {
  readonly ready: true;
}

function runtimeMode(): 'fixture' | 'postgres' {
  return process.env.ANALYTICS_DATA_SOURCE === 'postgres' ? 'postgres' : 'fixture';
}

/**
 * Lightweight, unauthenticated read-only probes for AppModule orchestration.
 * Intentionally excluded from OpenAPI (exact path contract) and NOT registered
 * in ExactReportingModule / ExactDashboardModule protected allowlists.
 */
@ApiExcludeController()
@Controller()
export class HealthController {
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
  ready(): ReadyResponse {
    return {
      status: 'ok',
      service: 'analytics',
      mode: runtimeMode(),
      ready: true,
    };
  }
}
