import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, resolve, sep } from 'node:path';
import { HttpError } from '../http/errors.ts';
import type { HttpResponse } from '../http/response.ts';
import { stream } from '../http/response.ts';
import type { Controller } from '../routing/router.ts';

const contentTypes: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
};

const forged = (): HttpError => {
  return new HttpError(400, 'INVALID_PATH', 'Chemin de fichier invalide');
};

const notFound = (): HttpError => {
  return new HttpError(404, 'NOT_FOUND', 'Fichier introuvable');
};

const isInside = (root: string, path: string): boolean => {
  return path.startsWith(root + sep);
};

// Vérifie un chemin demandé par le client, relatif au dossier racine, et renvoie le chemin absolu à servir.
// Un chemin forgé est refusé : remontée (..), segment vide ou « . », chemin absolu, antislash, octet nul,
// deux-points (lecteur « D:x » ou flux NTFS « x.txt:flux » sous Windows). Une fois ces formes exclues,
// le chemin résolu reste forcément dans la racine.
export const resolveSafePath = (root: string, requested: string): string => {
  if (/[\0\\:]/.test(requested) || isAbsolute(requested)) {
    throw forged();
  }
  for (const segment of requested.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw forged();
    }
  }

  return resolve(root, requested);
};

const realPathOrNull = async (path: string): Promise<string | null> => {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
};

// Sert un fichier du dossier racine en flux. Les liens symboliques qui sortent de la racine sont refusés.
export const serveFile = async (root: string, requested: string): Promise<HttpResponse> => {
  const path = resolveSafePath(root, requested);

  const [realRoot, realFile] = await Promise.all([realPathOrNull(resolve(root)), realPathOrNull(path)]);
  if (realRoot === null || realFile === null) {
    throw notFound();
  }
  if (!isInside(realRoot, realFile)) {
    throw forged();
  }

  const info = await stat(realFile);
  if (!info.isFile()) {
    throw notFound();
  }

  const contentType = contentTypes[extname(realFile).toLowerCase()] ?? 'application/octet-stream';
  return stream(createReadStream(realFile), contentType, 200, {
    'Content-Length': String(info.size),
    'X-Content-Type-Options': 'nosniff',
  });
};

// Contrôleur prêt à l'emploi : Route.get('/files/{path*}', serveFiles(config.uploadDir)).
export const serveFiles = (root: string, param: string = 'path'): Controller => {
  return (ctx) => serveFile(root, ctx.params[param] ?? '');
};
