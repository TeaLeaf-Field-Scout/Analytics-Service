import { randomUUID } from 'node:crypto';
import { Catch, HttpException, Logger } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ReportError } from '../application/report-query.js';

function httpErrorCode(status: number): string {
  switch (status) {
    case 400:
      return 'VALIDATION_ERROR';
    case 401:
      return 'AUTHENTICATION_REQUIRED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 405:
      return 'METHOD_NOT_ALLOWED';
    case 409:
      return 'CONFLICT';
    case 429:
      return 'RATE_LIMIT_EXCEEDED';
    default:
      return status >= 500 ? 'INTERNAL_ERROR' : 'HTTP_ERROR';
  }
}

@Catch()
export class ReportErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(ReportErrorFilter.name);

  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    const requested = response.getHeader('x-correlation-id') ?? http.getRequest<Request>().get('x-correlation-id');
    const correlationId =
      typeof requested === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(requested)
        ? requested
        : randomUUID();
    let reportError: ReportError;
    if (error instanceof ReportError) {
      reportError = error;
    } else if (error instanceof HttpException) {
      const status = error.getStatus();
      const message =
        status === 404
          ? 'The requested resource was not found.'
          : status === 405
            ? 'The HTTP method is not allowed.'
            : 'The request could not be completed.';
      reportError = new ReportError(status, httpErrorCode(status), message);
    } else {
      reportError = new ReportError(
        500,
        'INTERNAL_ERROR',
        'The report could not be generated.',
      );
      this.logger.error('Unexpected Analytics error (' + correlationId + ')');
    }
    response
      .setHeader('x-correlation-id', correlationId)
      .setHeader('Cache-Control', 'private, no-store')
      .status(reportError.status)
      .json({
        error: {
          code: reportError.code,
          message: reportError.message,
          correlationId,
        },
      });
  }
}
