import type { Middleware, RateLimiter } from '@projet/framework';
import {
  authenticate,
  compression,
  cors,
  createRateLimiter,
  jsonBody,
  logger,
  requireRole,
  securityHeaders,
  trustProxy,
} from '@projet/framework';
import { config } from './config.ts';

export const rateLimiter: RateLimiter = createRateLimiter(config.rateLimitMax, config.rateLimitWindowMs);

// Middlewares globaux, dans leur ordre d'exécution :
// 0. adresse du client transmise par le reverse proxy (TRUST_PROXY=true), avant tout ce qui s'en sert ;
// 1. logger, pour mesurer toute la requête et voir le statut final (429, 403...) ;
// 2. compression, pour que toutes les réponses suivantes (y compris 429 et erreurs) puissent être compressées ;
// 3. en-têtes de sécurité, posés sur toutes les réponses, y compris les erreurs ;
// 4. CORS avant la limite de débit, pour qu'un navigateur puisse lire une réponse 429 ;
// 5. limite de débit, avant toute lecture du corps ;
// 6. lecture du corps JSON (limité à la même taille que les téléversements).
export const globalMiddlewares: Middleware[] = [
  trustProxy(config.trustProxy),
  logger(),
  compression(),
  securityHeaders(config.securityHeaders),
  cors(config.corsEnabled, config.corsOrigins),
  rateLimiter.middleware,
  jsonBody(config.uploadMaxBytes),
];

// Niveaux d'accès, appliqués par groupe de routes.
export const authenticated: Middleware = authenticate(config.jwtSecret);
export const adminOnly: Middleware[] = [authenticated, requireRole('admin')];
