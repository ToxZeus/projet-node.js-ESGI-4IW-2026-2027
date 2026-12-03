import { HttpError, toErrorBody } from '../http/errors.ts';
import { sendResponse } from '../http/response.ts';
import type { Middleware } from '../routing/router.ts';

export interface RateLimiter {
  middleware: Middleware;
  stop: () => void;
}

export const createRateLimiter = (max: number, windowMs: number): RateLimiter => {
  const hits = new Map<string, number[]>();
  const timers = new Set<NodeJS.Timeout>();

  const middleware: Middleware = async (ctx, next) => {
    const ip = ctx.request.socket.remoteAddress ?? 'inconnue';
    const now = Date.now();
    const list = hits.get(ip) ?? [];

    if (list.length >= max) {
      const retryAfter = Math.ceil((list[0] + windowMs - now) / 1000);
      const error = new HttpError(429, 'TOO_MANY_REQUESTS', 'Trop de requêtes');
      sendResponse(ctx.response, {
        status: 429,
        format: 'json',
        headers: { 'Retry-After': String(retryAfter) },
        body: toErrorBody(error),
      });
      return;
    }

    list.push(now);
    hits.set(ip, list);

    const timer = setTimeout(() => {
      timers.delete(timer);
      list.shift();
      if (list.length === 0) {
        hits.delete(ip);
      }
    }, windowMs);
    timers.add(timer);

    await next();
  };

  const stop = (): void => {
    for (const timer of timers) {
      clearTimeout(timer);
    }
    timers.clear();
    hits.clear();
  };

  return { middleware, stop };
};
