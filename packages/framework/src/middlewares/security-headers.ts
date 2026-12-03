import type { Middleware } from '../routing/router.ts';

export const securityHeaders = (headers: Record<string, string>): Middleware => {
  return async (ctx, next) => {
    for (const [name, value] of Object.entries(headers)) {
      ctx.response.setHeader(name, value);
    }

    await next();
  };
};
