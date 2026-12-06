import { HttpError } from '../http/errors.ts';
import { sendResponse } from '../http/response.ts';
import type { Middleware } from '../routing/router.ts';

export const cors = (enabled: boolean, allowedOrigins: string[]): Middleware => {
  return async (ctx, next) => {
    if (!enabled) {
      await next();
      return;
    }

    const origin = ctx.request.headers.origin;
    if (origin === undefined) {
      await next();
      return;
    }

    if (!allowedOrigins.includes(origin)) {
      throw new HttpError(403, 'CORS_FORBIDDEN', 'Origine non autorisée');
    }

    ctx.response.setHeader('Access-Control-Allow-Origin', origin);
    ctx.response.setHeader('Vary', 'Origin');
    ctx.response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    ctx.response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (ctx.request.method === 'OPTIONS') {
      sendResponse(ctx.response, {
        status: 204,
        format: 'text',
        headers: {},
        body: '',
      });
      return;
    }

    await next();
  };
};
