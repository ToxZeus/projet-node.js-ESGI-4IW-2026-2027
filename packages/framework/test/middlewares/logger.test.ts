import { createServer } from 'node:http';
import { bareContext } from '../helpers/fake-request.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LogEntry } from '../../src/middlewares/logger.ts';
import { logger } from '../../src/middlewares/logger.ts';
import { json } from '../../src/http/response.ts';
import { HttpError } from '../../src/http/errors.ts';
import { handleRequest } from '../../src/routing/pipeline.ts';
import { Route } from '../../src/routing/routes.ts';
import { trustProxy } from '../../src/middlewares/trust-proxy.ts';

const callServer = async (
  middleware: ReturnType<typeof logger>,
  path: string,
  userAgent?: string,
): Promise<number> => {
  const server = createServer((req, res) => handleRequest(req, res, [middleware], true));
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });

  try {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Adresse du serveur introuvable');
    }
    const headers: Record<string, string> = {};
    if (userAgent !== undefined) {
      headers['User-Agent'] = userAgent;
    }
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { headers });
    return response.status;
  } finally {
    server.close();
  }
};

describe('logger', () => {
  afterEach(() => {
    Route.clear();
  });

  it('journalise méthode, url, statut, durée, ip, user-agent et nom de route', async () => {
    const entries: LogEntry[] = [];
    Route.get('/users', () => json({ ok: true })).name('users.index');

    const status = await callServer(logger((entry) => entries.push(entry)), '/v1/users', 'VitestAgent/1.0');

    expect(status).toBe(200);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      method: 'GET',
      url: '/v1/users',
      status: 200,
      userAgent: 'VitestAgent/1.0',
      routeName: 'users.index',
    });
    expect(entries[0].ip).not.toBe('');
    expect(entries[0].durationMs).toBeGreaterThanOrEqual(0);
  });

  it('journalise même si la route est inconnue ou lève une erreur', async () => {
    const entries: LogEntry[] = [];
    Route.get('/boom', () => {
      throw new HttpError(400, 'BAD', 'Erreur');
    });

    const status404 = await callServer(logger((entry) => entries.push(entry)), '/v1/absent');
    const status400 = await callServer(logger((entry) => entries.push(entry)), '/v1/boom');

    expect(status404).toBe(404);
    expect(status400).toBe(400);
    expect(entries[0].routeName).toBeNull();
    expect(entries[1].routeName).toBeNull();
  });

  it('journalise le statut final quand une erreur est levée dans la chaîne', async () => {
    const entries: LogEntry[] = [];
    Route.get('/prive', () => {
      throw new HttpError(401, 'UNAUTHORIZED', 'Jeton absent');
    }).name('prive');

    const status = await callServer(logger((entry) => entries.push(entry)), '/v1/prive');

    expect(status).toBe(401);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ status: 401, routeName: 'prive' });
  });

  it('utilise console.log par défaut si aucun writer n\'est fourni', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    Route.get('/ping', () => json({ ok: true }));

    await callServer(logger(), '/v1/ping');

    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});

describe('logger sans URL, méthode ni adresse', () => {
  it('journalise des valeurs de repli au lieu de planter', async () => {
    const entries: LogEntry[] = [];
    const ctx = bareContext();

    await logger((entry) => entries.push(entry))(ctx, async () => {});
    ctx.response.emit('close');

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ method: 'GET', url: '/', ip: 'inconnue', userAgent: '', routeName: null });
  });
});

describe('logger derrière un reverse proxy', () => {
  it("journalise l'adresse du client transmise par le proxy", async () => {
    const entries: LogEntry[] = [];
    const ctx = bareContext();
    ctx.request.headers['x-forwarded-for'] = '203.0.113.7';

    await logger((entry) => entries.push(entry))(ctx, async () => {
      await trustProxy(true)(ctx, async () => {});
    });
    ctx.response.emit('close');

    expect(entries[0].ip).toBe('203.0.113.7');
  });
});
