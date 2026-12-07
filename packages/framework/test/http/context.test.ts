import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { bareRequest } from '../helpers/fake-request.ts';
import { ServerResponse as NodeServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import type { Context } from '../../src/http/context.ts';
import { createContext } from '../../src/http/context.ts';

const callServer = async (
  path: string,
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<unknown> => {
  const server = createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });

  try {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Adresse du serveur introuvable');
    }
    const result = await fetch(`http://127.0.0.1:${address.port}${path}`);
    return await result.json();
  } finally {
    server.close();
  }
};

describe('createContext', () => {
  it('garde la requête et la réponse', async () => {
    const body = await callServer('/articles', (request, response) => {
      const ctx = createContext(request, response);
      response.end(JSON.stringify({
        sameRequest: ctx.request === request,
        sameResponse: ctx.response === response,
      }));
    });

    expect(body).toEqual({ sameRequest: true, sameResponse: true });
  });

  it('lit les paramètres de requête', async () => {
    const body = await callServer('/articles?page=2&tri=date', (request, response) => {
      const ctx = createContext(request, response);
      response.end(JSON.stringify(ctx.query));
    });

    expect(body).toEqual({ page: '2', tri: 'date' });
  });

  it('reçoit les paramètres de chemin', async () => {
    const body = await callServer('/users/42', (request, response) => {
      const ctx = createContext(request, response, { userId: '42' });
      response.end(JSON.stringify(ctx.params));
    });

    expect(body).toEqual({ userId: '42' });
  });

  it('a des valeurs vides par défaut', async () => {
    const body = await callServer('/', (request, response) => {
      const ctx = createContext(request, response);
      response.end(JSON.stringify({ params: ctx.params, query: ctx.query, user: ctx.user, route: ctx.route, body: ctx.body }));
    });

    expect(body).toEqual({ params: {}, query: {}, user: null, route: null, body: null });
  });

  it('se décompose dans un contrôleur', async () => {
    const controller = ({ params, query }: Context): string => {
      return `${params.userId}-${query.tri}`;
    };

    const body = await callServer('/users/7?tri=nom', (request, response) => {
      const ctx = createContext(request, response, { userId: '7' });
      response.end(JSON.stringify(controller(ctx)));
    });

    expect(body).toBe('7-nom');
  });
});

describe('createContext sans URL', () => {
  it('utilise la racine et des paramètres de requête vides', () => {
    const request = bareRequest();

    const ctx = createContext(request, new NodeServerResponse(request));

    expect(ctx.query).toEqual({});
    expect(ctx.params).toEqual({});
    expect(ctx.files).toEqual([]);
  });
});
