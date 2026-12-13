import { createServer } from 'node:http';
import { ServerResponse } from 'node:http';
import { bareRequest } from '../helpers/fake-request.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../../src/http/errors.ts';
import { handleRequest, handleUpgrade } from '../../src/routing/pipeline.ts';
import { json, sendResponse } from '../../src/http/response.ts';
import { closeWebSockets, websocket } from '../../src/http/websocket.ts';
import type { Middleware } from '../../src/routing/router.ts';
import { Route } from '../../src/routing/routes.ts';

interface Result {
  status: number;
  headers: Headers;
  body: unknown;
}

const callServer = async (method: string, path: string, middlewares: Middleware[], production: boolean): Promise<Result> => {
  const server = createServer((request, response) => handleRequest(request, response, middlewares, production));
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });

  try {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Adresse du serveur introuvable');
    }
    const result = await fetch(`http://127.0.0.1:${address.port}${path}`, { method });
    return {
      status: result.status,
      headers: result.headers,
      body: await result.json(),
    };
  } finally {
    server.close();
  }
};

const steps: string[] = [];

const step = (name: string): Middleware => {
  return async (_ctx, next) => {
    steps.push(`${name} avant`);
    await next();
    steps.push(`${name} après`);
  };
};

const controller = () => {
  steps.push('contrôleur');
  return json({ ok: true });
};

describe('handleRequest', () => {
  beforeEach(() => {
    steps.length = 0;
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    Route.clear();
    vi.restoreAllMocks();
  });

  it('appelle le contrôleur avec les paramètres de chemin', async () => {
    Route.get('/users/{id}', ({ params }) => json({ id: params.id }));

    const result = await callServer('GET', '/v1/users/42', [], true);

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ id: '42' });
  });

  it('expose la route résolue et sa version dans le contexte', async () => {
    Route.group({ version: 'v2', name: 'v2.' }, () => {
      Route.get('/users', ({ route }) => json({ version: route?.version, name: route?.name })).name('users');
    });

    const result = await callServer('GET', '/v2/users', [], true);

    expect(result.body).toEqual({ version: 'v2', name: 'v2.users' });
  });

  it('renvoie un 404 au format d’erreur unique', async () => {
    const result = await callServer('GET', '/v1/inconnue', [], true);

    expect(result.status).toBe(404);
    expect(result.body).toEqual({ error: { code: 'NOT_FOUND', message: 'Route introuvable', details: null } });
  });

  it('renvoie un 405 avec l’en-tête Allow', async () => {
    Route.get('/users', controller);
    Route.post('/users', controller);

    const result = await callServer('DELETE', '/v1/users', [], true);

    expect(result.status).toBe(405);
    expect(result.headers.get('allow')).toBe('GET, POST');
    expect(result.body).toEqual({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Méthode non autorisée', details: null } });
  });

  it('rend la main au middleware après le contrôleur (oignon)', async () => {
    const after: Middleware = async (ctx, next) => {
      steps.push('avant');
      await next();
      steps.push(`après, statut ${ctx.response.statusCode}`);
    };
    Route.get('/tasks', controller).middleware(after);

    await callServer('GET', '/v1/tasks', [], true);

    expect(steps).toEqual(['avant', 'contrôleur', 'après, statut 200']);
  });

  it('exécute les middlewares globaux, puis ceux des groupes, puis ceux de la route', async () => {
    Route.group({ middlewares: [step('groupe externe')] }, () => {
      Route.group({ middlewares: [step('groupe interne')] }, () => {
        Route.get('/tasks', controller).middleware(step('route'));
      });
    });

    await callServer('GET', '/v1/tasks', [step('global 1'), step('global 2')], true);

    expect(steps).toEqual([
      'global 1 avant',
      'global 2 avant',
      'groupe externe avant',
      'groupe interne avant',
      'route avant',
      'contrôleur',
      'route après',
      'groupe interne après',
      'groupe externe après',
      'global 2 après',
      'global 1 après',
    ]);
  });

  it('exécute les middlewares globaux même sans route', async () => {
    const header: Middleware = async (ctx, next) => {
      ctx.response.setHeader('X-Global', 'oui');
      await next();
    };

    const result = await callServer('GET', '/v1/inconnue', [header], true);

    expect(result.status).toBe(404);
    expect(result.headers.get('x-global')).toBe('oui');
  });

  it('laisse un middleware répondre sans poursuivre la chaîne', async () => {
    const refuse: Middleware = async (ctx) => {
      sendResponse(ctx.response, json({ refused: true }, 401));
    };
    Route.get('/profile', controller).middleware(refuse);

    const result = await callServer('GET', '/v1/profile', [], true);

    expect(result.status).toBe(401);
    expect(result.body).toEqual({ refused: true });
    expect(steps).toEqual([]);
  });

  it('n’envoie la réponse qu’une seule fois', async () => {
    const answerThenContinue: Middleware = async (ctx, next) => {
      sendResponse(ctx.response, json({ first: true }, 202));
      await next();
    };
    Route.get('/tasks', controller).middleware(answerThenContinue);

    const result = await callServer('GET', '/v1/tasks', [], true);

    expect(result.status).toBe(202);
    expect(result.body).toEqual({ first: true });
    expect(steps).toEqual(['contrôleur']);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('transforme une HttpError en réponse', async () => {
    Route.get('/admin', () => {
      throw new HttpError(403, 'FORBIDDEN', 'Accès refusé');
    });

    const result = await callServer('GET', '/v1/admin', [], true);

    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: { code: 'FORBIDDEN', message: 'Accès refusé', details: null } });
  });

  it('rattrape une erreur levée par un middleware avant la poursuite', async () => {
    const broken: Middleware = async () => {
      throw new Error('connexion à la base refusée');
    };
    Route.get('/tasks', controller).middleware(broken);

    const result = await callServer('GET', '/v1/tasks', [], true);

    expect(result.status).toBe(500);
    expect(result.body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'Erreur interne', details: null } });
  });

  it('rattrape une erreur levée après la poursuite', async () => {
    const error = new Error('après la poursuite');
    const brokenAfter: Middleware = async (_ctx, next) => {
      await next();
      throw error;
    };
    Route.get('/tasks', controller).middleware(brokenAfter);

    const result = await callServer('GET', '/v1/tasks', [], true);

    expect(result.status).toBe(200);
    expect(console.error).toHaveBeenCalledWith(error);
  });

  it('rattrape une erreur d’un contrôleur asynchrone', async () => {
    Route.get('/tasks', async () => {
      await Promise.resolve();
      throw new Error('panne asynchrone');
    });

    const result = await callServer('GET', '/v1/tasks', [], false);

    expect(result.status).toBe(500);
    expect(result.body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'panne asynchrone', details: null } });
  });
});

describe('handleRequest sans URL ni méthode', () => {
  afterEach(() => {
    Route.clear();
  });

  it('traite la requête comme un GET sur la racine', async () => {
    Route.get('/autre', () => json({}));
    const request = bareRequest();
    const response = new ServerResponse(request);

    await handleRequest(request, response, [], true);

    expect(response.statusCode).toBe(404);
    expect(response.writableEnded).toBe(true);
  });
});

describe('handleUpgrade', () => {
  afterEach(() => {
    Route.clear();
  });

  const upgradeServer = async (
    middlewares: Middleware[],
    path: string,
    headers: Record<string, string> = {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
      'Sec-WebSocket-Version': '13',
    },
  ): Promise<{ status: number; body: string }> => {
    const server = createServer();
    server.on('upgrade', (request, socket, head) => {
      void handleUpgrade(request, socket, head, middlewares, false);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const port = (server.address() as { port: number }).port;
      const { get } = await import('node:http');
      return await new Promise((resolve, reject) => {
        const req = get(`http://127.0.0.1:${port}${path}`, { headers });
        req.once('error', reject);
        req.once('upgrade', (res, socket) => {
          socket.destroy();
          resolve({ status: res.statusCode ?? 101, body: '' });
        });
        req.once('response', (res) => {
          let body = '';
          res.on('data', (c: Buffer) => (body += c.toString('utf8')));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        });
      });
    } finally {
      closeWebSockets();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };

  it('renvoie 404 si aucune route WebSocket ne correspond', async () => {
    const res = await upgradeServer([], '/v1/inconnue');
    expect(res.status).toBe(404);
    expect(JSON.parse(res.body)).toEqual({ error: { code: 'NOT_FOUND', message: 'Route introuvable', details: null } });
  });

  it('exécute les middlewares globaux et de route avant la poignée de main', async () => {
    const trace: string[] = [];
    const globalMw: Middleware = async (_ctx, next) => {
      trace.push('global');
      await next();
    };
    const routeMw: Middleware = async (_ctx, next) => {
      trace.push('route');
      await next();
    };
    Route.ws('/live', () => websocket(() => {})).middleware(routeMw);

    const res = await upgradeServer([globalMw], '/v1/live');
    expect(res.status).toBe(101);
    expect(trace).toEqual(['global', 'route']);
  });

  it('envoie une réponse HTTP normale si le contrôleur ws ne renvoie pas websocket()', async () => {
    Route.ws('/live', () => json({ rejected: true }, 403));

    const res = await upgradeServer([], '/v1/live');
    expect(res.status).toBe(403);
    expect(JSON.parse(res.body)).toEqual({ rejected: true });
  });

  it('rejette une mise à niveau sans en-têtes WebSocket valides', async () => {
    Route.ws('/live', () => websocket(() => {}));

    const res = await upgradeServer([], '/v1/live', { Connection: 'Upgrade', Upgrade: 'websocket' });
    expect(res.status).toBe(400);
  });

  it('traite une mise à niveau sans URL comme la racine', async () => {
    const { PassThrough } = await import('node:stream');
    const request = bareRequest();
    const socket = new PassThrough();
    socket.resume();
    await handleUpgrade(request, socket, Buffer.alloc(0), [], true);
    await vi.waitFor(() => {
      expect(socket.writableEnded).toBe(true);
    });
  });
});
