/**
 * Worker process: dispatches the transactional outbox and delivers notifications.
 * Same codebase and modules as the API, no HTTP listener. pg-boss provides scheduling and
 * retries for recurring jobs; the outbox loop itself is a simple poller using SKIP LOCKED so
 * several workers can run side by side.
 */
import 'reflect-metadata';
import { InvoicesService } from './finance/invoices.service';
import { PayoutsService } from './finance/payouts.service';
import { RtoTransfersService } from './vehicle/rto.service';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import PgBoss from 'pg-boss';
import { OffersService } from './acquisition/offers.service';
import { AppModule } from './app.module';
import { AuctionsService } from './auction/auctions.service';
import { DealerFeedService } from './auction/dealer-feed.service';
import { IntegrityService } from './auction/integrity.service';
import { PostWinService } from './auction/post-win.service';
import { ListingsService } from './listing/listings.service';
import { PlateMaskService } from './plate-masking/plate-mask.service';
import { ReservationsService } from './commerce/reservations.service';
import { loadRootEnv, readConfig } from './config/env';
import { DB, type Db } from './db/database';
import { NotifyService } from './notify/notify.module';
import { createLogger } from './platform/observability';
import { OutboxService } from './platform/outbox.service';

async function main() {
  loadRootEnv();
  const cfg = readConfig();
  const logger = new Logger('Worker');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: createLogger(cfg.LOG_FORMAT ?? 'pretty') });
  app.enableShutdownHooks();
  const db = app.get<Db>(DB);
  const outbox = app.get(OutboxService);
  const notify = app.get(NotifyService);

  // migrate:false: the schema and queues are installed by `db:migrate` (the app role has no DDL rights).
  const boss = new PgBoss({ connectionString: cfg.DATABASE_URL, schema: 'pgboss', migrate: false });
  boss.on('error', (err) => logger.error(`pg-boss: ${err.message}`));
  await boss.start();
  // Safety net: every minute, sweep queued notifications (covers crashes between enqueue and send).
  await boss.schedule('notifications.deliver', '* * * * *');
  await boss.work('notifications.deliver', async () => {
    while ((await notify.deliverQueued()) > 0) {
      /* drain */
    }
  });

  // Every minute: purchase offers past their validity become expired (ops gets a task).
  const offers = app.get(OffersService);
  await boss.schedule('offers.expire', '* * * * *');
  await boss.work('offers.expire', async () => {
    const n = await offers.expireDue();
    if (n) logger.log(`Expired ${n} purchase offer(s)`);
  });

  // Every minute: match open gateway orders (lost webhooks), lapse unpaid reservation holds, retry refunds.
  const reservations = app.get(ReservationsService);
  await boss.schedule('payments.reconcile', '* * * * *');
  await boss.work('payments.reconcile', async () => {
    const r = await reservations.reconcileAndExpire();
    if (r.captured || r.expired || r.refunds) logger.log(`Payments: ${r.captured} matched, ${r.expired} hold(s) lapsed, ${r.refunds} refund retry(ies)`);
  });

  // Every minute: auctions go live / close by the clock, seller windows lapse, unconfirmed winners default.
  const auctions = app.get(AuctionsService);
  await boss.schedule('auctions.tick', '* * * * *');
  await boss.work('auctions.tick', async () => {
    const r = await auctions.tick();
    if (r.live || r.closed || r.expired || r.defaulted) logger.log(`Auctions: ${r.live} live, ${r.closed} closed, ${r.expired} expired, ${r.defaulted} defaulted`);
  });

  // Every minute: missed inspection / payment deadlines default the dealer; reminders; open gateway orders are matched.
  const postWin = app.get(PostWinService);
  await boss.schedule('auctions.postwin', '* * * * *');
  await boss.work('auctions.postwin', async () => {
    const r = await postWin.sweep();
    if (r.defaulted || r.reminded || r.captured) logger.log(`Post-win: ${r.defaulted} defaulted, ${r.reminded} reminded, ${r.captured} payment(s) matched`);
  });

  // Every minute: wanted-car matches, watched auctions starting in 15 minutes, auctions ending in 2 minutes.
  const feed = app.get(DealerFeedService);
  await boss.schedule('auctions.alerts', '* * * * *');
  await boss.work('auctions.alerts', async () => {
    const r = await feed.run();
    if (r.matched || r.starting || r.ending) logger.log(`Auction alerts: ${r.matched} matched, ${r.starting} starting, ${r.ending} ending`);
  });

  // Nightly 02:00 IST: look for suspicious patterns between dealers (flags for ops; nobody is punished automatically).
  const integrity = app.get(IntegrityService);
  await boss.schedule('auctions.integrity', '30 20 * * *');
  await boss.work('auctions.integrity', async () => {
    const r = await integrity.scan();
    if (r.flagged) logger.log(`Auction integrity: ${r.flagged} new flag(s)`);
  });

  // Every minute: queue new front/rear/corner photos (and ones already live) for plate masking, then mask a batch.
  // Masked copies wait for a person to approve them; nothing is shown to buyers or dealers automatically.
  const plateMasks = app.get(PlateMaskService);
  await boss.schedule('media.plate_mask', '* * * * *');
  await boss.work('media.plate_mask', async () => {
    const queued = await plateMasks.scan();
    const r = await plateMasks.processDue();
    if (queued || r.processed || r.review || r.failed || r.retrying) {
      logger.log(`Plate masking: ${queued} queued, ${r.processed} masked, ${r.review} to review, ${r.failed} failed, ${r.retrying} to retry`);
    }
  });

  // Every 5 minutes: owner and trade listings past their end date expire and free the car's sales channel.
  const listings = app.get(ListingsService);
  await boss.schedule('listings.expire', '*/5 * * * *');
  await boss.work('listings.expire', async () => {
    const n = await listings.expireDue();
    if (n) logger.log(`Expired ${n} listing(s)`);
  });

  // Daily 10:00 IST: reminders for overdue invoices (each invoice at most every few days).
  const invoices = app.get(InvoicesService);
  await boss.schedule('invoices.remind', '30 4 * * *');
  await boss.work('invoices.remind', async () => {
    const n = await invoices.remindOverdue();
    if (n) logger.log(`Sent ${n} overdue invoice reminder(s)`);
  });

  // Every minute: payouts whose bank answer was lost, and penny drops still pending.
  const payouts = app.get(PayoutsService);
  await boss.schedule('payouts.reconcile', '* * * * *');
  await boss.work('payouts.reconcile', async () => {
    const r = await payouts.reconcile();
    if (r.checked || r.validations) logger.log(`Payouts: ${r.checked} checked, ${r.validations} bank account check(s) completed`);
  });

  // Daily 10:15 IST: RTO transfers past the 30-day limit (ops task, reminder to dealers and buyers).
  const rto = app.get(RtoTransfersService);
  await boss.schedule('rto.remind', '45 4 * * *');
  await boss.work('rto.remind', async () => {
    const n = await rto.remindOverdue();
    if (n) logger.log(`RTO: ${n} overdue transfer reminder(s)`);
  });

  // Every 5 seconds: start and close auctions on time (cars in a run end 2 minutes apart, so a once-a-minute cron is too
  // coarse). Idempotent and safe beside the cron job and other workers; a delayed loop never lets a late bid in,
  // because every bid is checked against the database clock in its own transaction.
  let closing = false;
  const closeTimer = setInterval(() => {
    if (closing) return;
    closing = true;
    auctions
      .closeDue()
      .then((r) => {
        if (r.live || r.closed) logger.log(`Auctions: ${r.live} live, ${r.closed} closed`);
      })
      .catch((err) => logger.error(`Auction close loop: ${(err as Error).message}`))
      .finally(() => {
        closing = false;
      });
  }, 5000);

  let running = true;
  const loop = async () => {
    while (running) {
      try {
        const n = await outbox.dispatchBatch(db);
        // Straight away, so that "you are outbid" reaches a phone within seconds; a full batch means more is waiting.
        if (n > 0) while ((await notify.deliverQueued(20)) === 20) {
          /* next batch */
        }
        if (n === 0) await new Promise((r) => setTimeout(r, 1000));
      } catch (err) {
        logger.error(`Outbox loop error: ${(err as Error).message}`);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  };
  void loop();
  logger.log('Worker started: outbox dispatcher + notification delivery');

  const shutdown = async () => {
    running = false;
    clearInterval(closeTimer);
    await boss.stop({ graceful: true, wait: true });
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
