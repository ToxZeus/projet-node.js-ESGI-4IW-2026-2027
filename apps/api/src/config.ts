import { loadConfig } from '@projet/framework';

// Module unique de configuration de l'application, transmis au kernel au démarrage.
// Les valeurs liées à l'environnement sont lues par le framework (loadConfig), et nulle part ailleurs.
export const config = loadConfig();

export const roles = ['user', 'admin'] as const;
export type Role = (typeof roles)[number];

export const visibilities = ['private', 'public'] as const;
export type Visibility = (typeof visibilities)[number];

export const pagination = {
  defaultLimit: 20,
  maxLimit: 50,
} as const;

export const uploadFolders = {
  avatars: 'avatars',
  covers: 'covers',
  photos: 'photos',
} as const;
