import { CanActivate, Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { Errors } from './errors';

/**
 * Route 4 (fixed-price dealer trade marketplace) is off unless TRADE_MARKETPLACE_ENABLED=true. While off,
 * every trade endpoint answers 404 as if it did not exist: dealers buy only by winning an auction (ADR 0017).
 */
@Injectable()
export class TradeMarketplaceGuard implements CanActivate {
  constructor(@Inject(APP_CONFIG) private readonly cfg: Pick<AppConfig, 'tradeMarketplace'>) {}

  canActivate(): boolean {
    if (!this.cfg.tradeMarketplace) throw Errors.notFound('Page');
    return true;
  }
}
