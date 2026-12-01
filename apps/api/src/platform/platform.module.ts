import { Global, Module, OnApplicationShutdown, Inject } from '@nestjs/common';
import { APP_CONFIG, readConfig, type AppConfig } from '../config/env';
import { createDb, DB, type Db } from '../db/database';
import { AuditService } from './audit.service';
import { OutboxService } from './outbox.service';
import { TransitionService } from './transition.service';

/** Global infrastructure: config, database, audit, outbox, state transitions. */
@Global()
@Module({
  providers: [
    { provide: APP_CONFIG, useFactory: () => readConfig() },
    { provide: DB, inject: [APP_CONFIG], useFactory: (cfg: AppConfig) => createDb(cfg.DATABASE_URL) },
    AuditService,
    OutboxService,
    TransitionService,
  ],
  exports: [APP_CONFIG, DB, AuditService, OutboxService, TransitionService],
})
export class PlatformModule implements OnApplicationShutdown {
  constructor(@Inject(DB) private readonly db: Db) {}
  async onApplicationShutdown(): Promise<void> {
    await this.db.destroy();
  }
}
