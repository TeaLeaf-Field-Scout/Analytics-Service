import { practiceTables, tablePath } from '../schema/practice-schema-v1.js';
import {
  SeedError,
  type SeedData,
  type SeedRow,
} from './practice-seed-data.js';

export type SeedQuery = <Row>(
  statement: string,
  values?: unknown[],
) => Promise<Row[]>;

function canonical(
  row: SeedRow,
  table: (typeof practiceTables)[number],
): string {
  return JSON.stringify(
    Object.entries(table.columns).map(([key, column]) => {
      const value = row[key];
      return column.type === 'timestamptz' && typeof value === 'string'
        ? value.replace(
            /(?:\.(\d{1,6}))?Z$/,
            (_match, fraction: string = '') =>
              '.' + fraction.padEnd(6, '0') + 'Z',
          )
        : value;
    }),
  );
}

export function compareSeedRows(
  expected: SeedData,
  actual: SeedData,
): 'empty' | 'identical' {
  if (practiceTables.every(({ name }) => actual[name].length === 0))
    return 'empty';
  for (const table of practiceTables) {
    const normalize = (rows: SeedRow[]) =>
      JSON.stringify(rows.map((row) => canonical(row, table)).sort());
    if (normalize(expected[table.name]) !== normalize(actual[table.name])) {
      throw new SeedError(
        'Existing practice data differs in ' +
          tablePath(table) +
          '. No records were changed.',
      );
    }
  }
  return 'identical';
}

export async function compareStoredSeed(query: SeedQuery, seed: SeedData) {
  const actual: SeedData = {};
  for (const table of practiceTables) {
    // Use UTC text from PostgreSQL so JS Date does not discard microseconds.
    const columns = Object.entries(table.columns).map(([name, column]) =>
      column.type === 'timestamptz'
        ? `to_char(${name} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS ${name}`
        : name,
    );
    actual[table.name] = await query<SeedRow>(
      'SELECT ' + columns.join(', ') + ' FROM ' + tablePath(table),
    );
  }
  return compareSeedRows(seed, actual);
}

export async function insertSeed(
  query: SeedQuery,
  seed: SeedData,
): Promise<void> {
  for (const table of practiceTables) {
    const rows = seed[table.name];
    if (!rows.length) continue;
    const columns = Object.keys(table.columns);
    const parameters = rows.flatMap((row) =>
      columns.map((column) => row[column]),
    );
    const placeholders = rows.map(
      (_, i) =>
        '(' +
        columns.map((_, j) => '$' + (i * columns.length + j + 1)).join(', ') +
        ')',
    );
    try {
      await query(
        'INSERT INTO ' +
          tablePath(table) +
          ' (' +
          columns.join(', ') +
          ') VALUES ' +
          placeholders.join(', '),
        parameters,
      );
    } catch (error) {
      const failure = error as {
        code?: unknown;
        driverError?: { code?: unknown };
      } | null;
      const code = failure?.driverError?.code ?? failure?.code;
      const state =
        typeof code === 'string' && /^[A-Z0-9]{5}$/.test(code)
          ? ' (SQLSTATE ' + code + ')'
          : '';
      throw new SeedError(
        'Seed insertion rejected for ' +
          tablePath(table) +
          state +
          '. Transaction rolled back.',
      );
    }
  }
}
