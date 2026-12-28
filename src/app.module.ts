import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import {
  DATABASE_READINESS_PROBE,
  HealthController,
  type DatabaseReadinessProbe,
} from './health.controller.js';
import { AnalyticsModule } from './analytics/analytics.module.js';
import { DatabaseModule } from './database/database.module.js';
import {
  DRIZZLE_CONNECTION,
  type DrizzleConnection,
} from './database/drizzle.connection.js';

@Module({
  imports: [AnalyticsModule, DatabaseModule],
  controllers: [AppController, HealthController],
  providers: [
    AppService,
    {
      provide: DATABASE_READINESS_PROBE,
      inject: [DRIZZLE_CONNECTION],
      useFactory: (connection: DrizzleConnection): DatabaseReadinessProbe => ({
        isReady: () => connection.ping(),
      }),
    },
  ],
})
export class AppModule {}
