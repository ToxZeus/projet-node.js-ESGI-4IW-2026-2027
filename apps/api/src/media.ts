import { join } from 'node:path';
import type { Context, Controller, HttpResponse } from '@projet/framework';
import { from, HttpError, Route, serveFile } from '@projet/framework';
import { canReadJourney, resolveOptionalUser } from './access.ts';
import { config, uploadFolders } from './config.ts';
import type { Visibility } from './config.ts';
import { kernel } from './kernel.ts';

// Images téléversées : la base ne garde que le nom du fichier, l'API renvoie l'URL qui le sert.

const coversDir = join(config.uploadDir, uploadFolders.covers);
const photosDir = join(config.uploadDir, uploadFolders.photos);

export const avatarUrl = (path: string | null): string | null => {
  return path === null ? null : Route.url('v1.avatars.show', { path });
};

export const coverUrl = (path: string | null): string | null => {
  return path === null ? null : Route.url('v1.covers.show', { path });
};

export const photoUrl = (path: string | null): string | null => {
  return path === null ? null : Route.url('v1.photos.show', { path });
};

interface OwnerRow {
  author_id: string;
  visibility: Visibility;
}

// Les noms de fichiers sont imprévisibles (UUID), mais cela ne suffit pas : l'URL de la photo d'un carnet privé
// peut circuler. Une image n'est servie que si son carnet est lisible par l'appelant, sinon c'est le même 404
// qu'un fichier absent. Le cache public n'est autorisé que pour les carnets publics.
const serveJourneyImage = async (dir: string, path: string, owner: OwnerRow | null, ctx: Context): Promise<HttpResponse> => {
  const user = resolveOptionalUser(ctx);
  if (owner === null || !canReadJourney(user, Number(owner.author_id), owner.visibility)) {
    throw new HttpError(404, 'NOT_FOUND', 'Fichier introuvable');
  }
  const response = await serveFile(dir, path);
  response.headers['Cache-Control'] = owner.visibility === 'public' ? 'public, max-age=3600' : 'private, no-store';
  return response;
};

export const serveCover: Controller = async (ctx) => {
  const path = ctx.params.path ?? '';
  const owner = await from<OwnerRow>('journeys')
    .select('author_id', 'visibility')
    .where('cover_path', '=', path)
    .first(kernel.db);
  return serveJourneyImage(coversDir, path, owner, ctx);
};

export const servePhoto: Controller = async (ctx) => {
  const path = ctx.params.path ?? '';
  const owner = await from<OwnerRow>('steps')
    .select('journeys.author_id', 'journeys.visibility')
    .join('journeys', 'journeys.id', 'steps.journey_id', 'INNER')
    .where('steps.photo_path', '=', path)
    .first(kernel.db);
  return serveJourneyImage(photosDir, path, owner, ctx);
};
