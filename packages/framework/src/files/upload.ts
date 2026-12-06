import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import type { IncomingHttpHeaders } from 'node:http';
import { join, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { HttpError } from '../http/errors.ts';
import type { Middleware } from '../routing/router.ts';

export interface UploadOptions {
  dir: string;
  maxBytes: number;
  allowedTypes: string[];
  maxFiles?: number;
  maxFieldBytes?: number;
}

export interface UploadedFile {
  field: string;
  originalName: string;
  filename: string;
  path: string;
  mimeType: string;
  size: number;
}

// Source du corps : une requête HTTP (IncomingMessage), ou tout flux lisible portant des en-têtes.
export type MultipartSource = Readable & { headers: IncomingHttpHeaders };

export interface MultipartData {
  fields: Record<string, string>;
  files: UploadedFile[];
}

const DEFAULT_MAX_FILES = 10;
const DEFAULT_MAX_FIELD_BYTES = 100_000;
const MAX_HEADER_BYTES = 8192;
const HEAD_BYTES = 16;

const extensions: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
};

const startsWith = (head: Buffer, text: string, offset: number = 0): boolean => {
  return head.subarray(offset, offset + text.length).toString('latin1') === text;
};

// Signatures (premiers octets) des types courants : le type déclaré par le client doit correspondre au contenu.
const signatures: Record<string, (head: Buffer) => boolean> = {
  'image/jpeg': (head) => head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff,
  'image/png': (head) => startsWith(head, '\x89PNG\r\n\x1a\n'),
  'image/gif': (head) => startsWith(head, 'GIF87a') || startsWith(head, 'GIF89a'),
  'image/webp': (head) => startsWith(head, 'RIFF') && startsWith(head, 'WEBP', 8),
  'application/pdf': (head) => startsWith(head, '%PDF-'),
};

const readParam = (header: string, key: string): string | null => {
  const match = new RegExp(`;\\s*${key}=(?:"([^"]*)"|([^;\\s]*))`, 'i').exec(header);
  if (match === null) {
    return null;
  }
  return match[1] ?? match[2];
};

const readBoundary = (contentType: string): string => {
  const type = contentType.split(';')[0].trim().toLowerCase();
  if (type !== 'multipart/form-data') {
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Le corps doit être en multipart/form-data');
  }
  const boundary = readParam(contentType, 'boundary');
  if (boundary === null || boundary === '' || boundary.length > 70) {
    throw new HttpError(400, 'MALFORMED_MULTIPART', 'Délimiteur multipart absent ou invalide');
  }
  return boundary;
};

const malformed = (message: string): HttpError => {
  return new HttpError(400, 'MALFORMED_MULTIPART', message);
};

interface PartHeaders {
  name: string;
  filename: string | null;
  type: string;
}

const parsePartHeaders = (raw: string): PartHeaders => {
  const headers = new Map<string, string>();
  for (const line of raw.split('\r\n')) {
    const colon = line.indexOf(':');
    if (colon <= 0) {
      throw malformed('En-tête de partie invalide');
    }
    headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }

  const disposition = headers.get('content-disposition') ?? '';
  const name = readParam(disposition, 'name');
  if (!disposition.toLowerCase().startsWith('form-data') || name === null) {
    throw malformed('Partie sans nom de champ');
  }

  const type = (headers.get('content-type') ?? 'text/plain').split(';')[0].trim().toLowerCase();
  return { name, filename: readParam(disposition, 'filename'), type };
};

interface FieldPart {
  kind: 'field';
  name: string;
  chunks: Buffer[];
  size: number;
}

interface FilePart {
  kind: 'file';
  file: UploadedFile;
  stream: Writable;
  head: Buffer;
}

interface SkippedPart {
  kind: 'skip';
}

type Part = FieldPart | FilePart | SkippedPart;

type State = 'preamble' | 'boundary' | 'headers' | 'body' | 'end';

export const removeUploadedFiles = async (files: UploadedFile[]): Promise<void> => {
  await Promise.all(files.map((file) => rm(file.path, { force: true })));
};

// Lecture en flux d'un corps multipart/form-data : les fichiers sont écrits sur disque au fil de l'eau
// (avec contre-pression), jamais gardés entiers en mémoire, sous un nom généré.
export const parseMultipart = async (request: MultipartSource, options: UploadOptions): Promise<MultipartData> => {
  const boundary = readBoundary(request.headers['content-type'] ?? '');
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const maxFieldBytes = options.maxFieldBytes ?? DEFAULT_MAX_FIELD_BYTES;
  const dir = resolve(options.dir);

  // Taille totale maximale du corps : les fichiers, plus un budget commun pour les champs texte et les en-têtes.
  const maxTotal = options.maxBytes * maxFiles + maxFieldBytes + MAX_HEADER_BYTES;
  const tooLarge = (): HttpError => new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Corps de requête trop volumineux');

  // Refus immédiat d'un corps annoncé trop gros, sans le lire.
  if (Number(request.headers['content-length'] ?? 0) > maxTotal) {
    throw tooLarge();
  }

  await mkdir(dir, { recursive: true });

  const dashBoundary = Buffer.from(`--${boundary}`);
  const delimiter = Buffer.from(`\r\n--${boundary}`);

  return new Promise((resolvePromise, reject) => {
    const fields: Record<string, string> = {};
    const files: UploadedFile[] = [];
    const written: string[] = [];
    const closed: Promise<void>[] = [];
    const streams: Writable[] = [];
    let buffer: Buffer = Buffer.alloc(0);
    let received = 0;
    let state: State = 'preamble';
    // Partie en cours ; « skip » hors d'une partie (avant la première, entre deux).
    let part: Part = { kind: 'skip' };
    let failed = false;
    let ended = false;

    const fail = (error: unknown): void => {
      if (failed) {
        return;
      }
      failed = true;
      request.off('data', onData);
      // Le reste du corps est lu et ignoré, pour que la réponse d'erreur parvienne au client.
      request.resume();
      for (const stream of streams) {
        stream.destroy();
      }
      void Promise.allSettled(closed)
        .then(() => Promise.all(written.map((path) => rm(path, { force: true }))))
        .finally(() => {
          reject(error);
        });
    };

    const startPart = (raw: string): void => {
      const headers = parsePartHeaders(raw);

      if (headers.filename === null) {
        part = { kind: 'field', name: headers.name, chunks: [], size: 0 };
        return;
      }
      // Champ fichier laissé vide dans un formulaire.
      if (headers.filename === '') {
        part = { kind: 'skip' };
        return;
      }
      if (files.length + 1 > maxFiles) {
        throw new HttpError(413, 'TOO_MANY_FILES', `Pas plus de ${maxFiles} fichier(s) par requête`);
      }
      if (!options.allowedTypes.includes(headers.type)) {
        throw new HttpError(415, 'UNSUPPORTED_FILE_TYPE', 'Type de fichier non autorisé', {
          field: headers.name,
          type: headers.type,
          allowed: options.allowedTypes,
        });
      }

      const filename = `${randomUUID()}${extensions[headers.type] ?? ''}`;
      const path = join(dir, filename);
      const stream = createWriteStream(path, { flags: 'wx' });
      streams.push(stream);
      written.push(path);
      const close = new Promise<void>((resolveClose, rejectClose) => {
        stream.once('error', rejectClose);
        stream.once('close', resolveClose);
      });
      // L'erreur est traitée par fail ; ce gestionnaire évite un rejet non géré en attendant la fin du corps.
      close.catch(() => {});
      closed.push(close);
      stream.once('error', fail);

      part = {
        kind: 'file',
        file: { field: headers.name, originalName: headers.filename, filename, path, mimeType: headers.type, size: 0 },
        stream,
        head: Buffer.alloc(0),
      };
    };

    const writePart = (data: Buffer): void => {
      if (data.length === 0) {
        return;
      }

      if (part.kind === 'skip') {
        throw malformed('Fichier sans nom');
      }

      if (part.kind === 'field') {
        part.size += data.length;
        if (part.size > maxFieldBytes) {
          throw new HttpError(413, 'FIELD_TOO_LARGE', `Champ « ${part.name} » trop volumineux`);
        }
        part.chunks.push(data);
        return;
      }

      part.file.size += data.length;
      if (part.file.size > options.maxBytes) {
        throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Fichier trop volumineux', {
          field: part.file.field,
          maxBytes: options.maxBytes,
        });
      }
      if (part.head.length < HEAD_BYTES) {
        part.head = Buffer.concat([part.head, data.subarray(0, HEAD_BYTES - part.head.length)]);
      }
      if (!part.stream.write(data)) {
        pauseUntilDrained(part.stream);
      }
    };

    // Contre-pression : la lecture reprend quand le disque a absorbé les données, ou quand le fichier est fermé
    // (un flux qui se termine n'émet plus « drain », la requête resterait sinon en pause).
    const pauseUntilDrained = (stream: Writable): void => {
      request.pause();
      const resume = (): void => {
        stream.off('drain', resume);
        stream.off('close', resume);
        request.resume();
      };
      stream.once('drain', resume);
      stream.once('close', resume);
    };

    const endPart = (): void => {
      if (part.kind === 'skip') {
        return;
      }
      if (part.kind === 'field') {
        fields[part.name] = Buffer.concat(part.chunks).toString('utf8');
        return;
      }

      const signature = signatures[part.file.mimeType];
      if (signature !== undefined && !signature(part.head)) {
        throw new HttpError(415, 'UNSUPPORTED_FILE_TYPE', 'Le contenu du fichier ne correspond pas à son type', {
          field: part.file.field,
          type: part.file.mimeType,
        });
      }
      part.stream.end();
      files.push(part.file);
    };

    const consume = (): void => {
      for (;;) {
        if (state === 'preamble') {
          const index = buffer.indexOf(dashBoundary);
          if (index === -1) {
            buffer = buffer.subarray(Math.max(0, buffer.length - (dashBoundary.length - 1)));
            return;
          }
          buffer = buffer.subarray(index + dashBoundary.length);
          state = 'boundary';
        } else if (state === 'boundary') {
          if (buffer.length < 2) {
            return;
          }
          const next = buffer.subarray(0, 2).toString('latin1');
          if (next === '--') {
            state = 'end';
            buffer = Buffer.alloc(0);
            return;
          }
          if (next !== '\r\n') {
            throw malformed('Délimiteur multipart invalide');
          }
          buffer = buffer.subarray(2);
          state = 'headers';
        } else if (state === 'headers') {
          const index = buffer.indexOf('\r\n\r\n');
          if (index === -1) {
            if (buffer.length > MAX_HEADER_BYTES) {
              throw malformed('En-têtes de partie trop longs');
            }
            return;
          }
          startPart(buffer.subarray(0, index).toString('utf8'));
          buffer = buffer.subarray(index + 4);
          state = 'body';
        } else if (state === 'body') {
          const index = buffer.indexOf(delimiter);
          if (index === -1) {
            // On garde la fin du tampon : elle peut être le début d'un délimiteur coupé entre deux morceaux.
            const safe = buffer.length - (delimiter.length - 1);
            if (safe > 0) {
              writePart(buffer.subarray(0, safe));
              buffer = buffer.subarray(safe);
            }
            return;
          }
          writePart(buffer.subarray(0, index));
          endPart();
          part = { kind: 'skip' };
          buffer = buffer.subarray(index + delimiter.length);
          state = 'boundary';
        } else {
          buffer = Buffer.alloc(0);
          return;
        }
      }
    };

    const onData = (chunk: Buffer): void => {
      received += chunk.length;
      buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      try {
        if (received > maxTotal) {
          throw tooLarge();
        }
        consume();
      } catch (error) {
        fail(error);
      }
    };

    request.on('data', onData);
    request.once('end', () => {
      ended = true;
      if (failed) {
        return;
      }
      if (state !== 'end') {
        fail(malformed('Corps multipart incomplet'));
        return;
      }
      Promise.all(closed).then(
        () => {
          resolvePromise({ fields, files });
        },
        fail,
      );
    });
    request.once('close', () => {
      if (!ended) {
        fail(new HttpError(400, 'REQUEST_ABORTED', 'Envoi interrompu'));
      }
    });
    request.once('error', fail);
  });
};

// Middleware de téléversement : les champs texte vont dans ctx.body (à valider comme un corps JSON),
// les fichiers dans ctx.files. Si la suite de la chaîne échoue, les fichiers reçus sont supprimés.
export const upload = (options: UploadOptions): Middleware => {
  return async (ctx, next) => {
    const data = await parseMultipart(ctx.request, options);
    ctx.body = data.fields;
    ctx.files = data.files;

    try {
      await next();
    } catch (error) {
      await removeUploadedFiles(data.files);
      throw error;
    }
  };
};
