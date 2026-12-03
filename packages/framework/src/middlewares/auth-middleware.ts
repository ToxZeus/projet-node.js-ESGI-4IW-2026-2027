import { verifyToken } from '../auth/auth.ts';
import { HttpError } from '../http/errors.ts';
import type { Middleware } from '../routing/router.ts';

export const authenticate = (secret: string): Middleware => {
  return async (ctx, next) => {
    const [type, token] = (ctx.request.headers.authorization ?? '').split(' ');
    if (type !== 'Bearer' || token === undefined) {
      throw new HttpError(401, 'UNAUTHORIZED', 'Jeton absent');
    }

    const user = verifyToken(token, secret);
    if (user === null) {
      throw new HttpError(401, 'UNAUTHORIZED', 'Jeton invalide ou expiré');
    }

    ctx.user = user;
    await next();
  };
};

export const requireRole = (role: string): Middleware => {
  return async (ctx, next) => {
    if (ctx.user === null) {
      throw new HttpError(401, 'UNAUTHORIZED', 'Jeton absent');
    }
    if (ctx.user.role !== role) {
      throw new HttpError(403, 'FORBIDDEN', 'Rôle insuffisant');
    }

    await next();
  };
};
