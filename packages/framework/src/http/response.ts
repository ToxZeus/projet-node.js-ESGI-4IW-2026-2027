import type { ServerResponse } from 'node:http';
import { pipeline, Readable } from 'node:stream';
import { createEncoder } from '../middlewares/compression.ts';
import { findHeader } from './headers.ts';

export interface HttpResponse {
  status: number;
  format: string;
  headers: Record<string, string>;
  body: unknown;
}

export interface ResponseFormat {
  contentType: string;
  serialize: (body: unknown) => string;
}

const toText = (body: unknown): string => {
  return String(body);
};

const toJson = (body: unknown): string => {
  return JSON.stringify(body);
};

const createDefaultFormats = (): Map<string, ResponseFormat> => {
  const defaultFormats = new Map<string, ResponseFormat>();
  defaultFormats.set('json', { contentType: 'application/json; charset=utf-8', serialize: toJson });
  defaultFormats.set('text', { contentType: 'text/plain; charset=utf-8', serialize: toText });
  defaultFormats.set('html', { contentType: 'text/html; charset=utf-8', serialize: toText });
  defaultFormats.set('xml', { contentType: 'application/xml; charset=utf-8', serialize: toText });
  return defaultFormats;
};

let formats = createDefaultFormats();

export const registerFormat = (name: string, format: ResponseFormat): void => {
  formats.set(name, format);
};

export const resetFormats = (): void => {
  formats = createDefaultFormats();
};

export const respond = (body: unknown, status: number = 200, format: string = 'json'): HttpResponse => {
  return { status, format, headers: {}, body };
};

export const json = (body: unknown, status: number = 200): HttpResponse => {
  return respond(body, status, 'json');
};

export const text = (body: string, status: number = 200): HttpResponse => {
  return respond(body, status, 'text');
};

export const html = (body: string, status: number = 200): HttpResponse => {
  return respond(body, status, 'html');
};

export const xml = (body: string, status: number = 200): HttpResponse => {
  return respond(body, status, 'xml');
};

// Réponse en flux (fichier, et plus tard événements) : le corps est transmis morceau par morceau,
// sans être chargé en mémoire. Le type de contenu est fourni par l'appelant.
export const stream = (
  body: Readable,
  contentType: string,
  status: number = 200,
  headers: Record<string, string> = {},
): HttpResponse => {
  return { status, format: 'stream', headers: { ...headers, 'Content-Type': contentType }, body };
};

export const sendResponse = (response: ServerResponse, result: HttpResponse): void => {
  if (response.writableEnded || response.headersSent) {
    // Un flux qui ne sera jamais envoyé est fermé, pour libérer sa ressource (descripteur de fichier...).
    if (result.body instanceof Readable) {
      result.body.destroy();
    }
    // En-têtes déjà envoyés (flux écrit à la main) : on ne peut plus changer la réponse, on la termine seulement.
    if (!response.writableEnded) {
      response.end();
    }
    return;
  }

  if (result.body instanceof Readable) {
    // Taille d'un flux : connue seulement si l'appelant l'a indiquée (fichier), sinon null.
    const declared = findHeader(result.headers, 'content-length');
    send(response, result.status, result.headers, result.body, declared === undefined ? null : Number(declared));
    return;
  }

  const format = formats.get(result.format);
  if (format === undefined) {
    throw new Error(`Format de réponse inconnu : ${result.format}`);
  }

  const payload = Buffer.from(format.serialize(result.body));
  send(response, result.status, { ...result.headers, 'Content-Type': format.contentType }, payload, payload.length);
};

// Écrit la réponse, compressée si le middleware de compression l'a demandé et que le corps s'y prête.
// En cas d'erreur de lecture ou de client parti, pipeline détruit tous les flux : rien ne fuit.
const send = (
  response: ServerResponse,
  status: number,
  headers: Record<string, string>,
  body: Readable | Buffer,
  length: number | null,
): void => {
  const encoder = createEncoder(response, headers, length);

  if (encoder === null) {
    response.writeHead(status, headers);
    if (body instanceof Readable) {
      pipeline(body, response, () => {});
    } else {
      response.end(body);
    }
    return;
  }

  // La taille compressée n'est pas connue à l'avance : la réponse part en morceaux (chunked).
  const compressedHeaders: Record<string, string> = { 'Content-Encoding': encoder.encoding };
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== 'content-length') {
      compressedHeaders[key] = value;
    }
  }
  response.writeHead(status, compressedHeaders);
  const source = body instanceof Readable ? body : Readable.from([body]);
  pipeline(source, encoder.compressor, encoder.counter, response, () => {});
};
