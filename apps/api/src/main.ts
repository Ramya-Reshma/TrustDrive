import { Logger } from '@nestjs/common';
import { loadRootEnv, readConfig } from './config/env';

async function bootstrap() {
  loadRootEnv();
  const { createApp } = await import('./app.factory');
  const app = await createApp();
  const cfg = readConfig();
  await app.listen(cfg.API_PORT);
  new Logger('Bootstrap').log(`Trust Drive API listening on http://localhost:${cfg.API_PORT} (NODE_ENV=${cfg.NODE_ENV})`);
}

bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});
