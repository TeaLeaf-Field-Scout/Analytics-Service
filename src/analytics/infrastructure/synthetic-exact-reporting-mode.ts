import type { ExportFormat } from '../application/estate-export.js';

export function syntheticExactReportingEnabled(env: NodeJS.ProcessEnv): boolean {
  const flag = env.ANALYTICS_SYNTHETIC_EXACT_REPORTING;
  if (flag === undefined || flag === 'false') return false;
  const off = (value: string | undefined) => value === undefined || value === 'false';
  if (flag !== 'true' ||
      (env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test') ||
      env.ANALYTICS_DATA_SOURCE !== 'fixture' || env.ANALYTICS_DB_ENABLED !== 'false' ||
      !off(env.ANALYTICS_SYNTHETIC_EXACT_DASHBOARD) ||
      !off(env.ANALYTICS_SYNTHETIC_EXACT_ESTATE_EXPORT) ||
      !off(env.ANALYTICS_EXPORT_TRIAL) || env.ANALYTICS_EXPORT_LOCAL !== undefined ||
      (env.ANALYTICS_POSTGRES_PROFILE !== undefined && env.ANALYTICS_POSTGRES_PROFILE !== 'baseline')) {
    throw new Error('Synthetic exact reporting requires isolated development/test fixture mode.');
  }
  return true;
}

export function syntheticExactEstateExportFormats(env: NodeJS.ProcessEnv): readonly ExportFormat[] {
  const formats: ExportFormat[] = [];
  for (const [format, flag] of [
    ['pdf', env.ANALYTICS_SYNTHETIC_EXACT_ESTATE_PDF], ['xlsx', env.ANALYTICS_SYNTHETIC_EXACT_ESTATE_XLSX],
  ] as const) {
    if (flag === undefined || flag === 'false') continue;
    if (flag !== 'true' || !syntheticExactReportingEnabled(env)) {
      throw new Error('Synthetic Estate ' + format.toUpperCase() + ' requires isolated cumulative reporting mode.');
    }
    formats.push(format);
  }
  return formats;
}
