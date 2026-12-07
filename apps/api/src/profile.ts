import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context, Controller, HttpResponse } from '@projet/framework';
import { from, HttpError, json, object, respond, Route, serveFiles, string, updateTable, upload, validate } from '@projet/framework';
import { config, uploadFolders } from './config.ts';
import { kernel } from './kernel.ts';

interface ProfileRow {
  id: string;
  email: string;
  display_name: string;
  role: string;
  avatar_path: string | null;
}

const PROFILE_COLUMNS = ['id', 'email', 'display_name', 'role', 'avatar_path'] as const;

const avatarsDir = join(config.uploadDir, uploadFolders.avatars);

const updateProfileSchema = object({
  // Au moins un caractère visible ; les espaces autour sont retirés avant l'enregistrement.
  displayName: string({ min: 1, max: 100, pattern: /\S/ }),
});

const toProfile = (row: ProfileRow) => {
  return {
    id: Number(row.id),
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    avatarUrl: row.avatar_path === null ? null : Route.url('v1.avatars.show', { path: row.avatar_path }),
  };
};

// Utilisateur du jeton : ces routes sont dans le groupe authentifié, ctx.user est donc toujours rempli.
const currentUserId = (ctx: Context): number => {
  if (ctx.user === null) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Jeton absent');
  }
  return ctx.user.userId;
};

// Un jeton valide dont le compte n'existe plus est traité comme un jeton invalide.
const findProfile = async (userId: number): Promise<ProfileRow> => {
  const row = await from<ProfileRow>('users')
    .select(...PROFILE_COLUMNS)
    .where('id', '=', userId)
    .first(kernel.db);
  if (row === null) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Compte introuvable');
  }
  return row;
};

const updateProfile = async (userId: number, data: Record<string, unknown>): Promise<ProfileRow> => {
  const rows = await updateTable<ProfileRow>('users', data)
    .where('id', '=', userId)
    .returning(...PROFILE_COLUMNS)
    .execute(kernel.db);
  if (rows.length === 0) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Compte introuvable');
  }
  return rows[0];
};

export const showProfile: Controller = async (ctx) => {
  return json(toProfile(await findProfile(currentUserId(ctx))));
};

export const editProfile: Controller = async (ctx) => {
  const userId = currentUserId(ctx);
  const data = validate(updateProfileSchema, ctx.body);
  return json(toProfile(await updateProfile(userId, { display_name: data.displayName.trim() })));
};

// Téléversement d'un avatar (champ « avatar » d'un formulaire multipart). L'ancien fichier est supprimé
// une fois le nouveau enregistré ; en cas d'échec, le middleware d'upload supprime le fichier reçu.
export const avatarUpload = upload({
  dir: avatarsDir,
  maxBytes: config.uploadMaxBytes,
  allowedTypes: config.uploadAllowedTypes,
  maxFiles: 1,
});

export const editAvatar: Controller = async (ctx) => {
  const userId = currentUserId(ctx);
  const file = ctx.files.find((candidate) => candidate.field === 'avatar');
  if (file === undefined) {
    throw new HttpError(422, 'VALIDATION_ERROR', 'Données invalides', [{ path: 'avatar', message: 'Fichier obligatoire' }]);
  }

  const previous = await findProfile(userId);
  const updated = await updateProfile(userId, { avatar_path: file.filename });
  if (previous.avatar_path !== null) {
    await rm(join(avatarsDir, previous.avatar_path), { force: true });
  }
  return json(toProfile(updated));
};

// Déconnexion : l'API est sans état, le client abandonne son jeton. L'expiration du jeton reste
// le mécanisme de sécurité (aucune liste de révocation n'est exigée).
export const logout: Controller = (): HttpResponse => {
  return respond('', 204, 'text');
};

export const serveAvatars: Controller = serveFiles(avatarsDir);
