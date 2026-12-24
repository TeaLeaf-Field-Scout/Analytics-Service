export interface CatalogQuery {
  query(statement: string, values: string[][]): Promise<{ rows: Record<string, unknown>[] }>;
}

export function catalog(client: CatalogQuery): Promise<Record<string, unknown> & { fingerprint: string }>;
export const owner: string;
export const reader: string;
export function digest(value: string): string;
