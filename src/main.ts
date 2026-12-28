import { NestFactory } from '@nestjs/core';
import { estateExportPath, parseExportBody, protectedReportingIngress } from './analytics/presentation/protected-reporting-ingress.js';
import {
  correlationIdMiddleware,
  createCorsMiddleware,
  createRateLimitMiddleware,
  resolveAllowedOrigins,
  resolveRateLimitConfig,
} from './analytics/presentation/correlation-id.middleware.js';
import { ReportErrorFilter } from './analytics/presentation/report-error.filter.js';
import { reportingTarget } from './database/database.config.js';
import { AppModule } from './app.module.js';
import { ExactDashboardModule } from './analytics/exact-dashboard.module.js';
import { ExactReportingModule } from './analytics/exact-reporting.module.js';
import { syntheticExactReportingEnabled, syntheticExactEstateExportFormats } from './analytics/infrastructure/synthetic-exact-reporting-mode.js';
import { syntheticDashboardEnabled } from './analytics/infrastructure/synthetic-dashboard-authority.js';
import { configureSwagger } from './analytics/presentation/openapi/swagger.js';

async function bootstrap() {
  const exactReporting = syntheticExactReportingEnabled(process.env);
  const exactDashboard = syntheticDashboardEnabled(process.env);
  const exportsEnabled = syntheticExactEstateExportFormats(process.env).length > 0;
  if (exactDashboard || exactReporting) {
    const module = exactReporting ? (exportsEnabled ? ExactReportingModule.withExports() : ExactReportingModule) : ExactDashboardModule;
    const app = await NestFactory.create(module);
    if (exactReporting) {
      app.use(protectedReportingIngress(exportsEnabled));
    }
    app.enableShutdownHooks();
    await app.listen(process.env.PORT ?? 3100, '127.0.0.1');
    return;
  }

  reportingTarget(process.env);
  const allowedOrigins = resolveAllowedOrigins(process.env);
  const rateLimit = resolveRateLimitConfig(process.env);
  const app = await NestFactory.create(AppModule);
  app.use(correlationIdMiddleware);
  if (allowedOrigins.length > 0) {
    app.use(createCorsMiddleware(allowedOrigins));
  }
  if (rateLimit) {
    app.use(createRateLimitMiddleware(rateLimit));
  }
  app.useGlobalFilters(new ReportErrorFilter());
  app.use(estateExportPath, parseExportBody);
  app.enableShutdownHooks();
  const docsEnabled = configureSwagger(app, process.env);
  const port = process.env.PORT ?? 3100;
  if (docsEnabled || process.env.ANALYTICS_DATA_SOURCE === 'postgres') {
    await app.listen(port, '127.0.0.1');
  } else {
    await app.listen(port);
  }
}
await bootstrap();
