import type { ArgumentsHost } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { ReportError } from '../application/report-query.js';
import { ReportErrorFilter } from './report-error.filter.js';

describe('Analytics HTTP error envelope', () => {
  function simulate(error: unknown, correlation?: string, responseCorrelation?: string) {
    const response = {
      getHeader: vi.fn(() => responseCorrelation),
      setHeader: vi.fn().mockReturnThis(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    const host = {
      switchToHttp: () => ({
        getRequest: () => ({ get: () => correlation }),
        getResponse: () => response,
      }),
    } as unknown as ArgumentsHost;
    new ReportErrorFilter().catch(error, host);
    return response;
  }

  it('preserves a known status and valid correlation ID', () => {
    const response = simulate(
      new ReportError(403, 'FORBIDDEN', 'Scope unavailable.'),
      'known-id',
    );
    expect(response.status).toHaveBeenCalledWith(403);
    expect(response.json).toHaveBeenCalledWith({
      error: {
        code: 'FORBIDDEN',
        message: 'Scope unavailable.',
        correlationId: 'known-id',
      },
    });
  });

  it('retains the export audit correlation on a post-audit error', () => {
    const response = simulate(new ReportError(503, 'AUDIT_COMMIT_UNCERTAIN', 'Audit outcome unavailable.'), undefined, 'audit-id');
    expect(response.json).toHaveBeenCalledWith({ error: {
      code: 'AUDIT_COMMIT_UNCERTAIN', message: 'Audit outcome unavailable.', correlationId: 'audit-id',
    } });
  });

  it('replaces an invalid correlation ID and hides unexpected error internals', () => {
    const logger = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    try {
      const response = simulate(
        new Error('private database exception'),
        'invalid id',
      );
      expect(response.status).toHaveBeenCalledWith(500);
      expect(response.json).toHaveBeenCalledWith({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'The report could not be generated.',
          correlationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        },
      });
      expect(response.setHeader).toHaveBeenCalledWith(
        'Cache-Control',
        'private, no-store',
      );
      expect(logger).toHaveBeenCalledTimes(1);
    } finally {
      logger.mockRestore();
    }
  });
});
