import type { IncomingMessage, ServerResponse } from 'node:http';
import type { TokenPayload } from '../auth/auth.ts';
import type { UploadedFile } from '../files/upload.ts';
import type { Query } from './query.ts';
import { parseQuery } from './query.ts';
import type { RouteDefinition } from '../routing/router.ts';

export interface Context {
  request: IncomingMessage;
  response: ServerResponse;
  // Adresse du client : celle de la connexion, ou celle transmise par un reverse proxy de confiance (trustProxy).
  ip: string;
  params: Record<string, string>;
  query: Query;
  user: TokenPayload | null;
  route: RouteDefinition | null;
  body: unknown;
  files: UploadedFile[];
}

export const createContext = (
  request: IncomingMessage,
  response: ServerResponse,
  params: Record<string, string> = {},
): Context => {
  return {
    request,
    response,
    ip: request.socket.remoteAddress ?? 'inconnue',
    params,
    query: parseQuery(request.url ?? '/'),
    user: null,
    route: null,
    body: null,
    files: [],
  };
};
