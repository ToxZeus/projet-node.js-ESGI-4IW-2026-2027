import type { IncomingMessage } from 'node:http';
import { HttpError } from './errors.ts';
import type { Middleware } from '../routing/router.ts';

export const readBody = (request: IncomingMessage, maxBytes: number): Promise<string> => {
  return new Promise((resolve, reject) => {
    let body = '';
    let size = 0;
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      size += Buffer.from(chunk).length;
      if (size > maxBytes) {
        reject(new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Corps de requête trop volumineux'));
        return;
      }
      body += chunk;
    });
    request.on('end', () => resolve(body));
    request.on('error', reject);
  });
};

export const jsonBody = (maxBytes: number): Middleware => {
  return async (ctx, next) => {
    const contentType = ctx.request.headers['content-type'] ?? '';
    if (contentType.includes('application/json')) {
      const raw = await readBody(ctx.request, maxBytes);
      if (raw !== '') {
        let data: unknown;
        try {
          data = JSON.parse(raw);
        } catch {
          throw new HttpError(400, 'INVALID_JSON', 'JSON invalide');
        }
        ctx.body = data;
      }
    }

    await next();
  };
};
