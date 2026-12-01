import { Logger } from '@nestjs/common';
import { maskPhone } from '@trust-drive/domain';
import type { AppConfig } from '../config/env';

export interface SmsSender {
  sendOtp(phoneE164: string, code: string): Promise<void>;
}
export const SMS_SENDER = Symbol('SMS_SENDER');

/** Development/test sender: logs instead of sending. Refused in production by config validation. */
export class ConsoleSmsSender implements SmsSender {
  private readonly logger = new Logger('SMS(console)');
  readonly sent: { phone: string; code: string }[] = [];
  async sendOtp(phoneE164: string, code: string): Promise<void> {
    this.sent.push({ phone: phoneE164, code });
    this.logger.log(`OTP for ${maskPhone(phoneE164)}: ${code}`);
  }
}

/**
 * MSG91 OTP API (DLT template registered with MSG91). Request shape follows MSG91's v5 "Send OTP"
 * API; verify against the current MSG91 documentation and your DLT template before go-live.
 */
export class Msg91SmsSender implements SmsSender {
  constructor(
    private readonly authKey: string,
    private readonly templateId: string,
  ) {}
  async sendOtp(phoneE164: string, code: string): Promise<void> {
    const url = new URL('https://control.msg91.com/api/v5/otp');
    url.searchParams.set('template_id', this.templateId);
    url.searchParams.set('mobile', phoneE164.replace('+', ''));
    url.searchParams.set('otp', code);
    const res = await fetch(url, { method: 'POST', headers: { authkey: this.authKey, 'content-type': 'application/json' } });
    if (!res.ok) throw new Error(`MSG91 responded ${res.status}`);
  }
}

export function createSmsSender(cfg: AppConfig): SmsSender {
  if (cfg.SMS_DRIVER === 'msg91') {
    if (!cfg.MSG91_AUTH_KEY || !cfg.MSG91_OTP_TEMPLATE_ID) throw new Error('MSG91_AUTH_KEY and MSG91_OTP_TEMPLATE_ID are required');
    return new Msg91SmsSender(cfg.MSG91_AUTH_KEY, cfg.MSG91_OTP_TEMPLATE_ID);
  }
  return new ConsoleSmsSender();
}
