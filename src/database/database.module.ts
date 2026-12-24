import { Module } from '@nestjs/common';
import { validatePostgresOrm, readDatabaseConfig } from './database.config.js';
import { analyticsMode } from '../analytics/infrastructure/analytics-mode.js';
import {
  DRIZZLE_CONNECTION,
  DRIZZLE_CONNECTION_CONFIG,
  DrizzleConnection,
} from './drizzle.connection.js';
import { postgresVersionPolicy } from './postgres-version-policy.mjs';
import type { DatabaseConfig } from './database.config.js';

@Module({
  providers: [
    {
      provide: DRIZZLE_CONNECTION_CONFIG,
      useFactory: () => {
        const policy = postgresVersionPolicy(process.env);
        if (policy.profile === 'pg17-isolated' && process.env.ANALYTICS_DATA_SOURCE !== 'postgres') {
          throw new Error('The PostgreSQL 17 profile requires explicit PostgreSQL mode.');
        }
        validatePostgresOrm(process.env);
        return analyticsMode(process.env) === 'postgres'
          ? readDatabaseConfig(process.env)
          : null;
      },
    },
    {
      provide: DRIZZLE_CONNECTION,
      inject: [DRIZZLE_CONNECTION_CONFIG],
      useFactory: (config: DatabaseConfig | null) =>
        new DrizzleConnection(config),
    },
  ],
  exports: [DRIZZLE_CONNECTION],
})
export class DatabaseModule {}
