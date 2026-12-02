import { Logger } from '@nestjs/common';
import { loadRootEnv, readConfig } from './config/env';

async function bootstrap() {
  loadRootEnv();
  const { createApp } = await import('./app.factory');
  const app = await createApp();
  const cfg = readConfig();
  // Keep idle connections open longer than the reverse proxy in front (Next.js rewrites, load
  // balancers): Node's 5 s default lets the server close a socket the proxy is about to reuse,
  // which surfaces as an intermittent 500 "socket hang up" (ECONNRESET).
  const server = app.getHttpServer() as import('node:http').Server;
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  await app.listen(cfg.API_PORT);
  new Logger('Bootstrap').log(`Trust Drive API listening on http://localhost:${cfg.API_PORT} (NODE_ENV=${cfg.NODE_ENV})`);
}

bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});
