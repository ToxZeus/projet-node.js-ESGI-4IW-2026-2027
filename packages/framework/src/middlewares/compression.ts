import type { ServerResponse } from 'node:http';
import { Transform } from 'node:stream';
import type { BrotliCompress, Deflate, Gzip } from 'node:zlib';
import { constants, createBrotliCompress, createDeflate, createGzip } from 'node:zlib';
import { findHeader } from '../http/headers.ts';
import type { Middleware } from '../routing/router.ts';

export type Encoding = 'br' | 'gzip' | 'deflate';

export interface CompressionOptions {
  threshold?: number;
  encodings?: Encoding[];
}

export interface CompressionStats {
  responses: number;
  originalBytes: number;
  compressedBytes: number;
}

export interface Encoder {
  encoding: Encoding;
  compressor: Transform;
  counter: Transform;
}

const DEFAULT_THRESHOLD = 1024;
const DEFAULT_ENCODINGS: Encoding[] = ['br', 'gzip', 'deflate'];

// Formats textuels uniquement : les images (JPEG, PNG, WebP...) sont déjà compressées.
const COMPRESSIBLE = /^(text\/(?!event-stream)|application\/(json|xml|javascript)|application\/[\w.-]+\+(json|xml)|image\/svg\+xml)/i;

interface Settings {
  encoding: Encoding | null;
  threshold: number;
}

// Choix fait par le middleware pour une réponse, appliqué par sendResponse au moment de l'écriture.
const settings = new WeakMap<ServerResponse, Settings>();

let stats: CompressionStats = { responses: 0, originalBytes: 0, compressedBytes: 0 };

export const compressionStats = (): CompressionStats => {
  return { ...stats };
};

export const resetCompressionStats = (): void => {
  stats = { responses: 0, originalBytes: 0, compressedBytes: 0 };
};

// Négociation de l'en-tête Accept-Encoding : le poids q le plus élevé l'emporte, l'ordre du serveur
// départage les égalités, q=0 refuse un encodage, « * » vaut pour les encodages non cités.
export const negotiateEncoding = (header: string | undefined, supported: readonly Encoding[]): Encoding | null => {
  const weights = new Map<string, number>();
  for (const part of (header ?? '').split(',')) {
    const [name, ...params] = part.split(';').map((item) => item.trim());
    if (name === '') {
      continue;
    }
    let weight = 1;
    for (const param of params) {
      const [key, value] = param.split('=').map((item) => item.trim());
      if (key.toLowerCase() === 'q') {
        const parsed = Number(value);
        weight = Number.isFinite(parsed) ? parsed : 0;
      }
    }
    weights.set(name.toLowerCase(), weight);
  }

  let best: Encoding | null = null;
  let bestWeight = 0;
  for (const encoding of supported) {
    const weight = weights.get(encoding) ?? weights.get('*') ?? 0;
    if (weight > bestWeight) {
      best = encoding;
      bestWeight = weight;
    }
  }
  return best;
};

export const compression = (options: CompressionOptions = {}): Middleware => {
  const threshold = options.threshold ?? DEFAULT_THRESHOLD;
  const encodings = options.encodings ?? DEFAULT_ENCODINGS;

  return async (ctx, next) => {
    settings.set(ctx.response, {
      encoding: negotiateEncoding(ctx.request.headers['accept-encoding'], encodings),
      threshold,
    });
    await next();
  };
};

// La réponse dépend de Accept-Encoding : ajouté à Vary sans écraser les valeurs déjà posées (CORS : Origin).
const addVary = (response: ServerResponse): void => {
  const current = response.getHeader('Vary');
  const values = (Array.isArray(current) ? current.join(',') : String(current ?? ''))
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value !== '');
  if (!values.some((value) => value === '*' || value.toLowerCase() === 'accept-encoding')) {
    values.push('Accept-Encoding');
  }
  response.setHeader('Vary', values.join(', '));
};

const createCompressor = (encoding: Encoding): BrotliCompress | Gzip | Deflate => {
  if (encoding === 'br') {
    // Qualité 4 : bon compromis vitesse / taille pour des réponses générées à la volée (11 par défaut, très lent).
    return createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 4 } });
  }
  return encoding === 'gzip' ? createGzip() : createDeflate();
};

// Appelé par sendResponse juste avant d'écrire les en-têtes. Renvoie de quoi compresser le corps,
// ou null si la compression ne s'applique pas : middleware absent, encodage refusé par le client,
// corps sous le seuil (taille connue), type déjà compressé, ou réponse déjà encodée.
export const createEncoder = (
  response: ServerResponse,
  headers: Record<string, string>,
  length: number | null,
): Encoder | null => {
  const current = settings.get(response);
  if (current === undefined) {
    return null;
  }
  addVary(response);

  const alreadyEncoded = findHeader(headers, 'content-encoding') !== undefined || response.hasHeader('Content-Encoding');
  if (
    current.encoding === null ||
    alreadyEncoded ||
    (length !== null && length < current.threshold) ||
    !COMPRESSIBLE.test(findHeader(headers, 'content-type') ?? '')
  ) {
    return null;
  }

  const compressor = createCompressor(current.encoding);
  let compressedBytes = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      compressedBytes += chunk.length;
      callback(null, chunk);
    },
    flush(callback) {
      stats.responses += 1;
      stats.originalBytes += compressor.bytesWritten;
      stats.compressedBytes += compressedBytes;
      callback();
    },
  });

  return { encoding: current.encoding, compressor, counter };
};
