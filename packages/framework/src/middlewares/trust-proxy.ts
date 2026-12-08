import type { Middleware } from '../routing/router.ts';

// Derrière un reverse proxy (Caddy en production), toutes les connexions viennent du proxy : sans ce middleware,
// le limiteur de débit compterait tous les clients ensemble et le logger n'afficherait qu'une seule adresse.
// Le proxy transmet l'adresse du client dans X-Forwarded-For ; on garde la dernière de la liste, celle qu'il a
// écrite lui-même. Les précédentes ont pu être envoyées par le client et ne sont pas fiables.
// À n'activer que si l'API n'est joignable qu'à travers le proxy : sinon, un client pourrait choisir son adresse
// et échapper à la limite de débit. Placé en premier, pour que les middlewares suivants voient la bonne adresse.
export const trustProxy = (enabled: boolean): Middleware => {
  return async (ctx, next) => {
    if (enabled) {
      const header = ctx.request.headers['x-forwarded-for'];
      const list = Array.isArray(header) ? header.join(',') : (header ?? '');
      const addresses = list
        .split(',')
        .map((address) => address.trim())
        .filter((address) => address !== '');
      const forwarded = addresses.at(-1);
      if (forwarded !== undefined) {
        ctx.ip = forwarded;
      }
    }

    await next();
  };
};
