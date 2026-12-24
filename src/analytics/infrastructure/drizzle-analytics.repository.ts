import { sql } from 'drizzle-orm';
import type { DrizzleConnection } from '../../database/drizzle.connection.js';
import { ReportError } from '../application/report-query.js';
import { PostgresAnalyticsReads } from './postgres-analytics.reads.js';

// Report statements are static, reviewed SQL. Only numbered value slots are
// replaced. Explicit params keep arrays intact for PostgreSQL ANY predicates.
function bindReportStatement(statement: string, values: unknown[] = []) {
  return sql.join(
    statement
      .split(/\$(\d+)/g)
      .map((part, index) =>
        index % 2 === 0 ? sql.raw(part) : sql.param(values[Number(part) - 1]),
      ),
  );
}

export class DrizzleAnalyticsRepository extends PostgresAnalyticsReads {
  constructor(database: Pick<DrizzleConnection, 'readOnly'>) {
    super(async (read) => {
      let reportError: ReportError | undefined;
      try {
        return await database.readOnly(async (transaction) => {
          try {
            return await read(
              async <T>(statement: string, values?: unknown[]) =>
                (
                  await transaction.execute(
                    bindReportStatement(statement, values),
                  )
                ).rows as T[],
            );
          } catch (error) {
            // Preserve only known report errors after the transaction rolls back.
            if (error instanceof ReportError) reportError = error;
            throw error;
          }
        });
      } catch (error) {
        throw reportError ?? error;
      }
    });
  }
}
