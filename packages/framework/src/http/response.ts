import type { ServerResponse } from 'node:http';
import { pipeline, Readable } from 'node:stream';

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
    response.writeHead(result.status, result.headers);
    // En cas d'erreur de lecture ou de client parti, pipeline détruit les deux flux : rien ne fuit.
    pipeline(result.body, response, () => {});
    return;
  }

  const format = formats.get(result.format);
  if (format === undefined) {
    throw new Error(`Format de réponse inconnu : ${result.format}`);
  }

  response.writeHead(result.status, { ...result.headers, 'Content-Type': format.contentType });
  response.end(format.serialize(result.body));
};
