import type { Middleware, Schema, UploadedFile, ValidationIssue } from '@projet/framework';
import { HttpError } from '@projet/framework';

// Outils communs aux routes qui acceptent un corps JSON ou un formulaire multipart (avec fichier).

const MULTIPART = 'multipart/form-data';

// Lance le middleware d'upload seulement pour un formulaire multipart : sans fichier, le client peut envoyer du JSON.
export const acceptForm = (uploadMiddleware: Middleware): Middleware => {
  return async (ctx, next) => {
    const contentType = (ctx.request.headers['content-type'] ?? '').toLowerCase();
    if (contentType.startsWith(MULTIPART)) {
      await uploadMiddleware(ctx, next);
      return;
    }
    await next();
  };
};

// Fichier attendu dans le champ donné. Un fichier envoyé sous un autre nom est refusé : il ne serait jamais
// rattaché à rien et resterait sur le disque. Le middleware d'upload le supprime quand l'erreur remonte.
export const pickFile = (files: UploadedFile[], field: string): UploadedFile | undefined => {
  const unexpected = files.find((file) => file.field !== field);
  if (unexpected !== undefined) {
    throw new HttpError(422, 'VALIDATION_ERROR', 'Données invalides', [
      { path: unexpected.field, message: `Fichier inattendu, seul le champ « ${field} » est accepté` },
    ]);
  }
  return files[0];
};

const fail = (path: string, message: string): { ok: false; issues: ValidationIssue[] } => {
  return { ok: false, issues: [{ path, message }] };
};

// Les champs d'un formulaire multipart sont toujours du texte : « 3 » est converti en 3 avant la validation.
export const formInteger = (schema: Schema<number>): Schema<number> => {
  return {
    parse: (input, path) => {
      const value = typeof input === 'string' && /^-?\d+$/.test(input.trim()) ? Number(input) : input;
      return schema.parse(value, path);
    },
  };
};

// Date de calendrier au format AAAA-MM-JJ, qui doit exister (le 2026-02-30 est refusé).
export const isoDate = (): Schema<string> => {
  return {
    parse: (input, path) => {
      if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input)) {
        return fail(path, 'Doit être une date au format AAAA-MM-JJ');
      }
      const date = new Date(`${input}T00:00:00Z`);
      if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== input) {
        return fail(path, "Cette date n'existe pas");
      }
      return { ok: true, value: input };
    },
  };
};

export interface TagListOptions {
  max: number;
  maxLength: number;
}

// Tags : une liste JSON, ou une chaîne « a, b » dans un formulaire. Ils sont nettoyés (espaces retirés,
// minuscules, doublons supprimés) avant de vérifier leur nombre et leur longueur.
export const tagList = (options: TagListOptions): Schema<string[]> => {
  return {
    parse: (input, path) => {
      const raw: unknown = typeof input === 'string' ? input.split(',') : input;
      if (!Array.isArray(raw)) {
        return fail(path, 'Doit être une liste de tags');
      }

      const tags: string[] = [];
      const issues: ValidationIssue[] = [];
      raw.forEach((item: unknown, index) => {
        if (typeof item !== 'string') {
          issues.push({ path: `${path}[${index}]`, message: 'Doit être une chaîne de caractères' });
          return;
        }
        const tag = item.trim().toLowerCase();
        if (tag.length > options.maxLength) {
          issues.push({ path: `${path}[${index}]`, message: `Doit contenir au plus ${options.maxLength} caractères` });
        } else if (tag !== '' && !tags.includes(tag)) {
          tags.push(tag);
        }
      });

      if (issues.length > 0) {
        return { ok: false, issues };
      }
      if (tags.length > options.max) {
        return fail(path, `Au plus ${options.max} tags`);
      }
      return { ok: true, value: tags };
    },
  };
};

// Une colonne DATE est lue par pg comme minuit en heure locale : la sérialiser en JSON la décalerait
// d'un jour à l'est de Greenwich (2026-06-01 deviendrait 2026-05-31T22:00:00.000Z à Paris).
export const formatDate = (value: Date | string): string => {
  if (typeof value === 'string') {
    return value;
  }
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${value.getFullYear()}-${month}-${day}`;
};
