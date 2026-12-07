import type { Context, TokenPayload } from '@projet/framework';
import { HttpError, verifyToken } from '@projet/framework';
import { config } from './config.ts';
import type { Visibility } from './config.ts';

// Utilisateur du jeton. Les routes qui l'appellent sont dans le groupe authentifié, ctx.user est donc
// toujours rempli ; la vérification protège une route déclarée par erreur hors de ce groupe.
export const currentUserId = (ctx: Context): number => {
  if (ctx.user === null) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Jeton absent');
  }
  return ctx.user.userId;
};

// Authentification optionnelle pour les routes publiques : un visiteur anonyme ne voit que les carnets
// publics, tandis qu'un utilisateur connecté voit aussi les siens, et un admin tous les carnets.
// Un jeton présent mais invalide reste une erreur 401, plutôt que d'être traité comme un visiteur anonyme.
export const resolveOptionalUser = (ctx: Context): TokenPayload | null => {
  const header = ctx.request.headers.authorization;
  if (header === undefined || header === '') {
    return null;
  }

  const [type, token] = header.split(' ');
  if (type !== 'Bearer' || token === undefined || token === '') {
    throw new HttpError(401, 'UNAUTHORIZED', 'Jeton invalide');
  }

  const user = verifyToken(token, config.jwtSecret);
  if (user === null) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Jeton invalide ou expiré');
  }

  return user;
};

// Un carnet public est lisible par tous ; un carnet privé par son auteur et par les admins.
export const canReadJourney = (user: TokenPayload | null, authorId: number, visibility: Visibility): boolean => {
  if (visibility === 'public') {
    return true;
  }
  if (user === null) {
    return false;
  }
  return user.role === 'admin' || user.userId === authorId;
};

// Identifiant numérique d'une URL (/journeys/{id}). Une valeur mal formée donne le même 404 qu'une
// ressource absente : le client n'apprend rien de plus.
export const parseId = (raw: string | undefined, notFoundMessage: string): number => {
  if (raw === undefined || !/^\d+$/.test(raw)) {
    throw new HttpError(404, 'NOT_FOUND', notFoundMessage);
  }
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new HttpError(404, 'NOT_FOUND', notFoundMessage);
  }
  return id;
};
