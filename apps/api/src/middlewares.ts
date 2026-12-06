import type { Middleware, RateLimiter } from '@projet/framework';
import { authenticate, cors, createRateLimiter, jsonBody, logger, requireRole, securityHeaders } from '@projet/framework';
import { config } from './config.ts';

export const rateLimiter: RateLimiter = createRateLimiter(config.rateLimitMax, config.rateLimitWindowMs);

// Middlewares globaux, dans leur ordre d'exécution :
// 1. logger en premier, pour mesurer toute la requête et voir le statut final (429, 403...) ;
// 2. en-têtes de sécurité, posés sur toutes les réponses, y compris les erreurs ;
// 3. CORS avant la limite de débit, pour qu'un navigateur puisse lire une réponse 429 ;
// 4. limite de débit, avant toute lecture du corps ;
// 5. lecture du corps JSON (limité à la même taille que les téléversements).
export const globalMiddlewares: Middleware[] = [
  logger(),
  securityHeaders(config.securityHeaders),
  cors(config.corsEnabled, config.corsOrigins),
  rateLimiter.middleware,
  jsonBody(config.uploadMaxBytes),
];

// Niveaux d'accès, appliqués par groupe de routes.
export const authenticated: Middleware = authenticate(config.jwtSecret);
export const adminOnly: Middleware[] = [authenticated, requireRole('admin')];
