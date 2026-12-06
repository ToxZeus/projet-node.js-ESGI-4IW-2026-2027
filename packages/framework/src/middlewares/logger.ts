import type { Middleware } from '../routing/router.ts';

export interface LogEntry {
  method: string;
  url: string;
  status: number;
  durationMs: number;
  ip: string;
  userAgent: string;
  routeName: string | null;
}

export type LogWriter = (entry: LogEntry) => void;

const defaultWriter: LogWriter = (entry) => {
  console.log(JSON.stringify(entry));
};

export const logger = (writer: LogWriter = defaultWriter): Middleware => {
  return async (ctx, next) => {
    const start = performance.now();

    // Journalisé à la fermeture de la réponse : une erreur levée dans la chaîne n'est transformée
    // en réponse (401, 404, 500...) qu'après le retour de next(), le statut n'est définitif qu'ici.
    ctx.response.once('close', () => {
      const durationMs = Math.round((performance.now() - start) * 100) / 100;
      const userAgentHeader = ctx.request.headers['user-agent'];
      writer({
        method: ctx.request.method ?? 'GET',
        url: ctx.request.url ?? '/',
        status: ctx.response.statusCode,
        durationMs,
        ip: ctx.request.socket.remoteAddress ?? 'inconnue',
        userAgent: typeof userAgentHeader === 'string' ? userAgentHeader : '',
        routeName: ctx.route?.name ?? null,
      });
    });

    await next();
  };
};
