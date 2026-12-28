import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { reportingTarget, reportingAuditMarker, reportingAuditMarkerSql, type DatabaseConfig } from './database.config.js';
import { acceptsPostgresVersion } from './postgres-version-policy.mjs';
import { drizzleSchema } from './schema/drizzle-schema.js';

export const DRIZZLE_CONNECTION = Symbol('DRIZZLE_CONNECTION');
export const DRIZZLE_CONNECTION_CONFIG = Symbol('DRIZZLE_CONNECTION_CONFIG');

type DrizzleDatabase = NodePgDatabase<typeof drizzleSchema>;
type ReadTransaction = Parameters<
  Parameters<DrizzleDatabase['transaction']>[0]
>[0];

export class DrizzleConnection implements OnModuleInit, OnModuleDestroy {
  private active?: pg.Pool;

  constructor(private readonly config: DatabaseConfig | null) {}

  async onModuleInit(): Promise<void> {
    if (!this.config || this.active) return;
    const config = this.config;
    const pool = new pg.Pool({
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.username,
      password: config.password,
      connectionTimeoutMillis: config.timeoutMs,
      statement_timeout: config.timeoutMs,
      max: config.poolSize,
      idleTimeoutMillis: config.idleTimeoutMs,
      application_name: 'tealeaf-analytics-drizzle',
      ...(config.ssl ? { ssl: config.ssl } : {}),
    });
    // An idle client can fail independently of a request. pg evicts it.
    pool.on('error', () => {});
    try {
      const { rows } = await pool.query<{
        database: string;
        username: string;
        version: string;
        readOnly: string;
        elevated: boolean;
        marker: string;
        auditMarker: string | null;
      }>(`
        SELECT current_database() AS database, current_user AS username,
               current_setting('server_version_num') AS version,
               current_setting('default_transaction_read_only') AS "readOnly",
               shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()),'pg_database') marker,
               ${reportingAuditMarkerSql} AS "auditMarker",
               (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
                 OR EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)) AS elevated
        FROM pg_roles r WHERE rolname = current_user
      `);
      const status = rows[0];
      if (
        rows.length !== 1 ||
        status.database !== config.database ||
        status.username !== config.username ||
        !acceptsPostgresVersion(config.versionPolicy, status.version) ||
        (reportingTarget(process.env) && status.auditMarker !== reportingAuditMarker) ||
        (config.database === 'tealeaf_p5_clone' && status.marker !== 'tealeaf disposable historical migration phase 2.5.2') ||
        status.readOnly !== 'on' ||
        status.elevated !== false
      ) {
        throw new Error('Unexpected database identity or privileges.');
      }
      this.active = pool;
    } catch {
      await pool.end().catch(() => undefined);
      throw new Error('Could not initialize the local Drizzle connection.');
    }
  }

  async readOnly<T>(
    read: (transaction: ReadTransaction) => Promise<T>,
  ): Promise<T> {
    if (!this.active) {
      throw new Error('The Drizzle connection is disabled or not initialized.');
    }
    const pool = this.active;
    let client: pg.PoolClient | undefined;
    let connectionError: Error | undefined;
    let discard = true;
    let signalLoss!: () => void;
    const connectionLost = new Promise<void>((resolve) => {
      signalLoss = resolve;
    });
    const onError = (error: Error) => {
      connectionError ??= error;
      signalLoss();
    };
    try {
      client = await new Promise<pg.PoolClient>((resolve, reject) => {
        pool.connect((error, checkedOut) => {
          if (error || !checkedOut) {
            reject(error ?? new Error('No PostgreSQL client was acquired.'));
            return;
          }
          // The pool has removed its idle listener at this point.
          checkedOut.on('error', onError);
          resolve(checkedOut);
        });
      });
      // Binding Drizzle to the client keeps checkout and release under one owner.
      const database = drizzle(client, { schema: drizzleSchema });
      const result = await database.transaction(
        (transaction) => {
          if (connectionError) throw connectionError;
          return Promise.race([
            read(transaction),
            connectionLost.then(() => {
              throw connectionError;
            }),
          ]);
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
      if (connectionError) throw connectionError;
      discard = false;
      return result;
    } catch {
      throw new Error('The local Drizzle database read failed.');
    } finally {
      if (client) {
        client.removeListener('error', onError);
        client.release(discard);
      }
    }
  }

  async ping(): Promise<boolean> {
    if (!this.active) return false;
    try {
      await this.active.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    const active = this.active;
    this.active = undefined;
    try {
      await active?.end();
    } catch {
      throw new Error('Could not close the local Drizzle connection cleanly.');
    }
  }
}
