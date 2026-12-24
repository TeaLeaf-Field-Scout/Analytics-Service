import { randomUUID } from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';

export const estateExportPath = '/api/v1/analytics/estates/export';
const jsonExport = express.json({ limit: 4096, inflate: false });
export function parseExportBody(req: Request, res: Response, next: NextFunction) {
  jsonExport(req, res, (error?: { status?: number }) => {
    if (!error) { next(); return; }
    const correlationId = randomUUID();
    const tooLarge = error.status === 413;
    res.set({
      'Cache-Control': 'private, no-store', 'x-correlation-id': correlationId, 'X-Content-Type-Options': 'nosniff',
    }).status(tooLarge ? 413 : 400).json({
      error: { code: tooLarge ? 'REQUEST_TOO_LARGE' : 'VALIDATION_ERROR',
        message: tooLarge ? 'The export request is too large.' : 'Invalid JSON request.', correlationId },
    });
  });
}

export function protectedReportingIngress(exportsEnabled: boolean) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (exportsEnabled && req.method === 'POST' && req.path === estateExportPath) {
      parseExportBody(req, res, next);
      return;
    }
    if (req.method !== 'GET' || ![
      '/api/v1/analytics/dashboard', '/api/v1/analytics/estates', '/api/v1/analytics/divisions',
      '/api/v1/analytics/observations', '/api/v1/analytics/diseases', '/api/v1/analytics/suspected-vs-confirmed',
      '/api/v1/analytics/bottlenecks', '/api/v1/analytics/filters',
    ].includes(req.path)) {
      res.status(404).end();
      return;
    }
    next();
  };
}
