import type { Request, Response } from 'express';
import type { Observable } from 'rxjs';

/**
 * Writes an Observable to the response as Server-Sent Events. Unlike Nest's @Sse(), errors thrown *before* this call
 * (permissions, not found) are ordinary HTTP errors with the right status, because no header has been sent yet.
 * `no-transform` keeps compressing proxies (Next.js) from buffering the stream; X-Accel-Buffering does the same for nginx.
 */
export function pipeSse(req: Request, res: Response, source: Observable<{ data: unknown }>): void {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'private, no-cache, no-store, no-transform, must-revalidate');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  const sub = source.subscribe({
    next: (e) => {
      res.write(`data: ${JSON.stringify(e.data)}\n\n`);
    },
    error: () => res.end(),
    complete: () => res.end(),
  });
  req.on('close', () => sub.unsubscribe());
}
