import { ConsoleLogger, Injectable, type LoggerService, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import type { RequestWithContext } from '../common/request-context';

// ------------------------------------------------------------------ structured logs
/**
 * One JSON object per line (level, time, context, message, extra fields): what log shippers
 * (CloudWatch, Loki, Datadog) parse without regexes. Used when LOG_FORMAT=json (default in production).
 */
export class JsonLogger implements LoggerService {
  private write(level: string, message: unknown, context?: string, extra?: Record<string, unknown>) {
    const line: Record<string, unknown> = { level, time: new Date().toISOString(), context, ...extra };
    if (message instanceof Error) {
      line.msg = message.message;
      line.stack = message.stack;
    } else if (typeof message === 'object' && message !== null) Object.assign(line, message);
    else line.msg = String(message);
    process.stdout.write(`${JSON.stringify(line)}\n`);
  }
  log(message: unknown, context?: string) {
    this.write('info', message, context);
  }
  error(message: unknown, stack?: string, context?: string) {
    this.write('error', message, context, stack ? { stack } : undefined);
  }
  warn(message: unknown, context?: string) {
    this.write('warn', message, context);
  }
  debug(message: unknown, context?: string) {
    this.write('debug', message, context);
  }
  verbose(message: unknown, context?: string) {
    this.write('verbose', message, context);
  }
}

export function createLogger(format: 'json' | 'pretty'): LoggerService {
  return format === 'json' ? new JsonLogger() : new ConsoleLogger();
}

// ------------------------------------------------------------------ metrics (Prometheus text format)
const BUCKETS = [0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

/** Minimal in-process registry: HTTP request counts and latency histograms. Gauges are computed on scrape. */
export class HttpMetrics {
  private readonly counts = new Map<string, number>();
  private readonly histos = new Map<string, { buckets: number[]; sum: number; count: number }>();

  observe(method: string, route: string, status: number, seconds: number) {
    const cls = `${Math.floor(status / 100)}xx`;
    const key = `${method}|${route}|${cls}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    const hk = `${method}|${route}`;
    const h = this.histos.get(hk) ?? { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };
    BUCKETS.forEach((b, i) => {
      if (seconds <= b) h.buckets[i]!++;
    });
    h.sum += seconds;
    h.count++;
    this.histos.set(hk, h);
  }

  render(): string {
    const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const out = ['# HELP td_http_requests_total HTTP requests by route and status class', '# TYPE td_http_requests_total counter'];
    for (const [k, v] of this.counts) {
      const [m, r, c] = k.split('|');
      out.push(`td_http_requests_total{method="${m}",route="${esc(r!)}",status="${c}"} ${v}`);
    }
    out.push('# HELP td_http_request_duration_seconds HTTP request latency', '# TYPE td_http_request_duration_seconds histogram');
    for (const [k, h] of this.histos) {
      const [m, r] = k.split('|');
      const labels = `method="${m}",route="${esc(r!)}"`;
      BUCKETS.forEach((b, i) => out.push(`td_http_request_duration_seconds_bucket{${labels},le="${b}"} ${h.buckets[i]}`));
      out.push(`td_http_request_duration_seconds_bucket{${labels},le="+Inf"} ${h.count}`);
      out.push(`td_http_request_duration_seconds_sum{${labels}} ${h.sum.toFixed(6)}`);
      out.push(`td_http_request_duration_seconds_count{${labels}} ${h.count}`);
    }
    return out.join('\n');
  }
}
export const httpMetrics = new HttpMetrics();

/**
 * Access log + metrics. Logs the route template (never query strings, bodies, phone numbers or tokens),
 * status, duration, request id and the acting user's id.
 */
@Injectable()
export class AccessLogMiddleware implements NestMiddleware {
  constructor(private readonly logger: LoggerService) {}
  use(req: Request, res: Response, next: NextFunction): void {
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const seconds = Number(process.hrtime.bigint() - started) / 1e9;
      const r = req as RequestWithContext;
      // Express sets req.route on matched routes; unmatched paths collapse into one label (bounded cardinality).
      const route = req.route?.path ? `${req.baseUrl}${req.route.path}` : 'unmatched';
      httpMetrics.observe(req.method, route, res.statusCode, seconds);
      if (route === '/healthz' || route === '/readyz' || route === '/metrics') return;
      this.logger.log(
        {
          msg: 'http',
          method: req.method,
          route,
          status: res.statusCode,
          duration_ms: Math.round(seconds * 1000),
          request_id: r.requestId,
          user_id: r.actor?.userId ?? null,
        },
        'HTTP',
      );
    });
    next();
  }
}

// ------------------------------------------------------------------ rate limiting
/**
 * Per-IP fixed-window limits on the API. In-memory: correct for one API instance; with several instances
 * the effective limit multiplies (ADR 0008 trigger: move to Redis). OTP and auth endpoints keep their own
 * stricter, database-backed limits.
 */
export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private lastSweep = Date.now();
  constructor(private readonly perMinute: number) {}

  /** Returns seconds to wait, or 0 when the request is allowed. */
  hit(key: string, now = Date.now()): number {
    if (now - this.lastSweep > 60_000) {
      for (const [k, w] of this.windows) if (now - w.start >= 60_000) this.windows.delete(k);
      this.lastSweep = now;
    }
    const w = this.windows.get(key);
    if (!w || now - w.start >= 60_000) {
      this.windows.set(key, { start: now, count: 1 });
      return 0;
    }
    w.count++;
    return w.count > this.perMinute ? Math.ceil((w.start + 60_000 - now) / 1000) : 0;
  }
}

export function rateLimitMiddleware(limiter: RateLimiter) {
  return (req: Request, res: Response, next: NextFunction) => {
    // Gateway webhooks and the local storage emulator are exempt (signed, and not user-driven).
    const url = req.originalUrl;
    if (url.startsWith('/v1/webhooks') || url.startsWith('/v1/dev-storage')) return next();
    const wait = limiter.hit(req.ip ?? 'unknown');
    if (!wait) return next();
    res.setHeader('Retry-After', String(wait));
    res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests, try again later', details: { retry_after_seconds: wait }, request_id: (req as RequestWithContext).requestId ?? null } });
  };
}
