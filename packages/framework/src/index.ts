// API publique du framework : tout ce qu'une application importe depuis « @projet/framework ».
export const VERSION = '1.0.0';

// Noyau : cycle de vie, configuration, métriques
export * from './kernel/kernel.ts';
export * from './kernel/metrics.ts';
export * from './config/config.ts';
export * from './config/validate-config.ts';

// Routage : motifs, registre statique, groupes, versions, URL nommées, pipeline en oignon
export * from './routing/pattern.ts';
export * from './routing/router.ts';
export * from './routing/routes.ts';
export * from './routing/url.ts';
export * from './routing/pipeline.ts';

// Requête et réponse : contexte, paramètres de requête, corps JSON, formats de réponse, erreurs
export * from './http/context.ts';
export * from './http/query.ts';
export * from './http/body.ts';
export * from './http/headers.ts';
export * from './http/response.ts';
export * from './http/events.ts';
export * from './http/websocket.ts';
export * from './http/errors.ts';
export * from './http/error-handler.ts';

// Middlewares fournis
export * from './middlewares/auth-middleware.ts';
export * from './middlewares/compression.ts';
export * from './middlewares/cors.ts';
export * from './middlewares/logger.ts';
export * from './middlewares/rate-limit.ts';
export * from './middlewares/security-headers.ts';
export * from './middlewares/trust-proxy.ts';

// Validation
export * from './validation/schema.ts';

// Base de données : pool PostgreSQL et Query Builder
export * from './db/pool.ts';
export * from './db/query-builder.ts';

// Authentification : hachage et jetons signés
export * from './auth/auth.ts';

// Fichiers : téléversement en flux et service de fichiers
export * from './files/upload.ts';
export * from './files/serve.ts';

// Interface de commande : pilotage du serveur avec node:readline
export * from './cli/console.ts';
