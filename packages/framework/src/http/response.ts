import type { ServerResponse } from 'node:http';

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

export const sendResponse = (response: ServerResponse, result: HttpResponse): void => {
  if (response.writableEnded) {
    return;
  }

  // En-têtes déjà envoyés (flux écrit à la main) : on ne peut plus changer la réponse, on la termine seulement.
  if (response.headersSent) {
    response.end();
    return;
  }

  const format = formats.get(result.format);
  if (format === undefined) {
    throw new Error(`Format de réponse inconnu : ${result.format}`);
  }

  response.writeHead(result.status, { ...result.headers, 'Content-Type': format.contentType });
  response.end(format.serialize(result.body));
};
