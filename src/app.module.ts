import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { HealthController } from './health.controller.js';
import { AnalyticsModule } from './analytics/analytics.module.js';
import { DatabaseModule } from './database/database.module.js';

@Module({
  imports: [AnalyticsModule, DatabaseModule],
  controllers: [AppController, HealthController],
  providers: [AppService],
})
export class AppModule {}
