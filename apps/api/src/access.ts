import type { Context } from '@projet/framework';
import { HttpError } from '@projet/framework';

// Utilisateur du jeton. Les routes qui l'appellent sont dans le groupe authentifié, ctx.user est donc
// toujours rempli ; la vérification protège une route déclarée par erreur hors de ce groupe.
export const currentUserId = (ctx: Context): number => {
  if (ctx.user === null) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Jeton absent');
  }
  return ctx.user.userId;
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
