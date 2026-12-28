import { ReportError, type ReportQueryDto } from './report-query.js';

export const REPORT_READ_PERMISSION = 'analytics.report.read_scoped';
export const ESTATE_EXPORT_PERMISSION = 'analytics.estate.export_scoped';
export const MAX_AUTHORIZED_PAIRS = 100;

export interface AuthorizedPair {
  readonly estateId: string;
  readonly divisionId: string;
}

export interface PairCatalogue {
  readonly estates: readonly { id: string }[];
  readonly divisions: readonly { id: string; estateId: string }[];
}

export interface DashboardAuthority {
  evaluate(credential: string | undefined, stage: 'read' | 'release'): Promise<unknown>;
}

export const DASHBOARD_AUTHORITY = Symbol('DASHBOARD_AUTHORITY');
export const EXACT_DASHBOARD_REPOSITORY = Symbol('EXACT_DASHBOARD_REPOSITORY');

function unavailable() {
  return new ReportError(503, 'ANALYTICS_UNAVAILABLE', 'Reporting authorization is unavailable.');
}

function denied() {
  return new ReportError(403, 'FORBIDDEN', 'The requested reporting scope is unavailable.');
}

function invalidSession() {
  return new ReportError(401, 'AUTHENTICATION_REQUIRED', 'A valid synthetic reporting session is required.');
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

export function pairAllowsDivision(
  pairs: readonly AuthorizedPair[],
  division: { id: string; estateId: string },
): boolean {
  return pairs.some(pair => pair.estateId === division.estateId && pair.divisionId === division.id);
}

export function validateExactPairs(value: unknown, catalogue: PairCatalogue): readonly AuthorizedPair[] {
  if (!Array.isArray(value)) throw unavailable();
  if (value.length === 0) throw denied();
  // Enforce the cap strictly on raw evaluator output BEFORE deduplication.
  if (value.length > MAX_AUTHORIZED_PAIRS) throw unavailable();

  const pairs = new Map<string, AuthorizedPair>();
  for (const entry of value) {
    if (!record(entry) || !identifier(entry.estateId) || !identifier(entry.divisionId)) {
      throw unavailable();
    }
    const { estateId, divisionId } = entry;
    const estates = catalogue.estates.filter(estate => estate.id === estateId);
    // The existing reporting rows reference Division by ID. Reject a catalogue
    // that cannot resolve that ID uniquely before any report rows are loaded.
    const divisions = catalogue.divisions.filter(division => division.id === divisionId);
    if (estates.length !== 1 || divisions.length !== 1 || divisions[0].estateId !== estateId) {
      throw unavailable();
    }
    pairs.set(JSON.stringify([estateId, divisionId]), Object.freeze({ estateId, divisionId }));
  }
  return Object.freeze([...pairs.keys()].sort().map(key => pairs.get(key)!));
}

export function assertExactFilters(pairs: readonly AuthorizedPair[], query: ReportQueryDto) {
  if (!pairs.some(pair =>
    (query.estateId === undefined || pair.estateId === query.estateId) &&
    (query.divisionId === undefined || pair.divisionId === query.divisionId)
  )) throw denied();
}

export async function evaluateDashboardAuthority(
  authority: DashboardAuthority,
  credential: string | undefined,
  stage: 'read' | 'release',
  catalogueFor: (workspaceId: string) => PairCatalogue,
  purpose: 'dashboard' | 'estate-export' = 'dashboard',
) {
  let result: unknown;
  try {
    result = await authority.evaluate(credential, stage);
  } catch {
    throw unavailable();
  }
  if (!record(result)) throw unavailable();
  if (result.kind === 'invalid-session') throw invalidSession();
  if (
    result.kind !== 'synthetic-session' ||
    !identifier(result.actorId) || !identifier(result.workspaceId) ||
    !identifier(result.sessionId) || !identifier(result.revision) ||
    typeof result.expiresAt !== 'number' || !Number.isFinite(result.expiresAt) ||
    typeof result.revoked !== 'boolean' ||
    !Array.isArray(result.permissions) || !result.permissions.every(identifier) ||
    typeof result.syntheticReportEnabled !== 'boolean'
  ) throw unavailable();
  if (result.revoked || result.expiresAt <= Date.now()) throw invalidSession();
  if (!result.syntheticReportEnabled || !result.permissions.includes(REPORT_READ_PERMISSION)) {
    throw denied();
  }
  const canExportEstate = result.permissions.includes(ESTATE_EXPORT_PERMISSION) && result.syntheticExportEnabled === true;
  if (purpose === 'estate-export' && !canExportEstate) throw denied();
  const pairs = validateExactPairs(result.pairs, catalogueFor(result.workspaceId));
  const { actorId, workspaceId, sessionId, revision, expiresAt } = result;
  const bind = (operation: typeof purpose) => JSON.stringify([
    actorId, workspaceId, sessionId, operation, revision, expiresAt, pairs,
  ]);
  return {
    pairs, binding: bind(purpose), reportBinding: bind('dashboard'), exportBinding: bind('estate-export'),
    canExportEstate, actorId, workspaceId, sessionId,
  };
}

export function assertUnchangedAuthorization(initial: string, current: string) {
  if (initial !== current) throw denied();
}
