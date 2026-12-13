import { createServer } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockQuery, mockClose, mockCreatePool } = vi.hoisted(() => {
  const query = vi.fn();
  const close = vi.fn(async () => {});
  const createPool = vi.fn((_url: string) => ({
    query,
    transaction: vi.fn(),
    close,
  }));
  return { mockQuery: query, mockClose: close, mockCreatePool: createPool };
});

vi.mock('../../src/db/pool.ts', () => {
  return { createPool: mockCreatePool };
});

import type { Config } from '../../src/config/config.ts';
import { loadConfig } from '../../src/config/config.ts';
import { events } from '../../src/http/events.ts';
import { json } from '../../src/http/response.ts';
import type { Kernel } from '../../src/kernel/kernel.ts';
import { createKernel } from '../../src/kernel/kernel.ts';
import type { Middleware } from '../../src/routing/router.ts';
import { Route } from '../../src/routing/routes.ts';
import { websocket } from '../../src/http/websocket.ts';

const makeConfig = (overrides: Partial<Config> = {}): Config => {
  return {
    ...loadConfig(),
    host: '127.0.0.1',
    port: 3000,
    databaseUrl: 'postgres://user:pass@localhost:5432/db',
    jwtSecret: 'secret-de-test',
    ...overrides,
  };
};

const kernels: Kernel[] = [];

const track = (kernel: Kernel): Kernel => {
  kernels.push(kernel);
  return kernel;
};

describe('createKernel', () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockQuery.mockResolvedValue({ rows: [{ '?column?': 1 }], rowCount: 1 });
    mockClose.mockClear();
    mockCreatePool.mockClear();
  });

  afterEach(async () => {
    for (const kernel of kernels) {
      await kernel.stop();
    }
    kernels.length = 0;
    Route.clear();
  });

  describe('boot', () => {
    it('valide la configuration et refuse de démarrer en nommant la valeur fautive', async () => {
      const kernel = track(createKernel({ config: makeConfig({ jwtSecret: '' }), routes: () => {} }));

      await expect(kernel.boot()).rejects.toThrow('JWT_SECRET est obligatoire');
      expect(mockCreatePool).not.toHaveBeenCalled();
      expect(kernel.booted).toBe(false);
    });

    it('ouvre la base avec la chaîne de connexion et vérifie la connexion', async () => {
      const kernel = track(createKernel({ config: makeConfig(), routes: () => {} }));

      await kernel.boot();

      expect(mockCreatePool).toHaveBeenCalledWith('postgres://user:pass@localhost:5432/db');
      expect(mockQuery).toHaveBeenCalledWith('SELECT 1');
      expect(kernel.booted).toBe(true);
      expect(kernel.db.query).toBe(mockQuery);
    });

    it('ferme le pool et propage l’erreur si la base est injoignable', async () => {
      mockQuery.mockRejectedValueOnce(new Error('connexion refusée'));
      const kernel = track(createKernel({ config: makeConfig(), routes: () => {} }));

      await expect(kernel.boot()).rejects.toThrow('connexion refusée');
      expect(mockClose).toHaveBeenCalledOnce();
      expect(kernel.booted).toBe(false);
    });

    it('enregistre les routes avec la version par défaut de la configuration', async () => {
      const kernel = track(
        createKernel({
          config: makeConfig({ apiDefaultVersion: 'v2' }),
          routes: () => {
            Route.get('/users', () => json([]));
          },
        }),
      );

      await kernel.boot();

      expect(Route.find('GET', '/v2/users').route).not.toBeNull();
      expect(Route.find('GET', '/v1/users').route).toBeNull();
    });

    it('vide le registre avant d’enregistrer les routes', async () => {
      Route.get('/ancienne', () => json({}));
      const kernel = track(createKernel({ config: makeConfig(), routes: () => {} }));

      await kernel.boot();

      expect(Route.find('GET', '/v1/ancienne').route).toBeNull();
    });

    it('ne démarre qu’une seule fois', async () => {
      const routes = vi.fn();
      const kernel = track(createKernel({ config: makeConfig(), routes }));

      await kernel.boot();
      await kernel.boot();

      expect(routes).toHaveBeenCalledOnce();
      expect(mockCreatePool).toHaveBeenCalledOnce();
    });
  });

  describe('db', () => {
    it('lève une erreur explicite si la base n’est pas ouverte', () => {
      const kernel = createKernel({ config: makeConfig(), routes: () => {} });

      expect(() => kernel.db).toThrow("La base de données n'est pas ouverte");
    });
  });

  describe('start', () => {
    it('démarre le serveur et sert les routes déclarées', async () => {
      const kernel = track(
        createKernel({
          config: makeConfig(),
          routes: () => {
            Route.get('/ping', () => json({ pong: true }));
          },
        }),
      );

      const address = await kernel.start({ port: 0 });
      const response = await fetch(`http://${address.host}:${address.port}/v1/ping`);

      expect(kernel.running).toBe(true);
      expect(address.host).toBe('127.0.0.1');
      expect(address.port).toBeGreaterThan(0);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ pong: true });
    });

    it('applique les middlewares globaux', async () => {
      const global: Middleware = async (ctx, next) => {
        ctx.response.setHeader('X-Global', 'oui');
        await next();
      };
      const kernel = track(
        createKernel({
          config: makeConfig(),
          middlewares: [global],
          routes: () => {
            Route.get('/ping', () => json({ pong: true }));
          },
        }),
      );

      const address = await kernel.start({ port: 0 });
      const response = await fetch(`http://${address.host}:${address.port}/v1/ping`);

      expect(response.headers.get('X-Global')).toBe('oui');
    });

    it('masque le détail des erreurs en production', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const kernel = track(
        createKernel({
          config: makeConfig({ nodeEnv: 'production' }),
          routes: () => {
            Route.get('/boom', () => {
              throw new Error('détail interne');
            });
          },
        }),
      );

      const address = await kernel.start({ port: 0 });
      const response = await fetch(`http://${address.host}:${address.port}/v1/boom`);

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({
        error: { code: 'INTERNAL_ERROR', message: 'Erreur interne', details: null },
      });
      vi.restoreAllMocks();
    });

    it('utilise l’adresse et le port de la configuration par défaut', async () => {
      const probe = track(createKernel({ config: makeConfig(), routes: () => {} }));
      const { port } = await probe.start({ port: 0 });
      await probe.stop();

      const kernel = track(createKernel({ config: makeConfig({ port }), routes: () => {} }));
      const address = await kernel.start();

      expect(address).toEqual({ host: '127.0.0.1', port });
    });

    it('renvoie le port demandé si le serveur ne fournit pas son adresse', async () => {
      const { Server } = await import('node:http');
      const spy = vi.spyOn(Server.prototype, 'address').mockReturnValueOnce(null);
      const kernel = track(createKernel({ config: makeConfig(), routes: () => {} }));

      const address = await kernel.start({ port: 0 });

      expect(address).toEqual({ host: '127.0.0.1', port: 0 });
      spy.mockRestore();
    });

    it('refuse un second démarrage', async () => {
      const kernel = track(createKernel({ config: makeConfig(), routes: () => {} }));
      await kernel.start({ port: 0 });

      await expect(kernel.start({ port: 0 })).rejects.toThrow('Le serveur est déjà démarré');
    });

    it('propage l’erreur si le port est déjà utilisé', async () => {
      const first = track(createKernel({ config: makeConfig(), routes: () => {} }));
      const { port } = await first.start({ port: 0 });
      const second = track(createKernel({ config: makeConfig(), routes: () => {} }));

      await expect(second.start({ port })).rejects.toThrow('EADDRINUSE');
      expect(second.running).toBe(false);
    });
  });

  describe('stop', () => {
    it('ferme le serveur, exécute les hooks puis ferme la base', async () => {
      const order: string[] = [];
      mockClose.mockImplementationOnce(async () => {
        order.push('base');
      });
      const kernel = createKernel({ config: makeConfig(), routes: () => {} });
      kernel.onStop(() => {
        order.push('hook 1');
      });
      kernel.onStop(async () => {
        order.push('hook 2');
      });
      const address = await kernel.start({ port: 0 });

      await kernel.stop();

      expect(order).toEqual(['hook 1', 'hook 2', 'base']);
      expect(kernel.running).toBe(false);
      expect(kernel.booted).toBe(false);
      await expect(fetch(`http://${address.host}:${address.port}/v1/ping`)).rejects.toThrow();
    });

    it('ne fait rien si le kernel n’a pas démarré', async () => {
      const hook = vi.fn();
      const kernel = createKernel({ config: makeConfig(), routes: () => {} });
      kernel.onStop(hook);

      await kernel.stop();

      expect(hook).toHaveBeenCalledOnce();
      expect(mockClose).not.toHaveBeenCalled();
    });

    it('propage l’erreur de fermeture du serveur', async () => {
      const kernel = track(createKernel({ config: makeConfig(), routes: () => {} }));
      await kernel.start({ port: 0 });
      const { Server } = await import('node:http');
      const originalClose = Server.prototype.close;
      const spy = vi.spyOn(Server.prototype, 'close').mockImplementationOnce(function (this: InstanceType<typeof Server>, callback) {
        originalClose.call(this);
        callback?.(new Error('fermeture impossible'));
        return this;
      });

      await expect(kernel.stop()).rejects.toThrow('fermeture impossible');
      spy.mockRestore();
    });

    it('laisse les requêtes en cours se terminer et refuse les nouvelles', async () => {
      let release = (): void => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let entered = (): void => {};
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const kernel = track(
        createKernel({
          config: makeConfig(),
          routes: () => {
            Route.get('/lent', async () => {
              entered();
              await gate;
              return json({ fini: true });
            });
          },
        }),
      );
      const address = await kernel.start({ port: 0 });
      const url = `http://${address.host}:${address.port}/v1/lent`;

      const pending = fetch(url);
      await started;
      const stopping = kernel.stop();

      await expect(fetch(url)).rejects.toThrow();
      release();
      const response = await pending;
      await stopping;

      expect(response.status).toBe(200);
      expect(response.headers.get('connection')).toBe('close');
      expect(await response.json()).toEqual({ fini: true });
      expect(mockClose).toHaveBeenCalledOnce();
    });

    it('coupe après le délai d’arrêt une réponse dont les en-têtes sont déjà partis', async () => {
      let release = (): void => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let entered = (): void => {};
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const kernel = track(
        createKernel({
          config: makeConfig(),
          shutdownTimeoutMs: 20,
          routes: () => {
            Route.get('/bloque', async ({ response }) => {
              response.writeHead(200, { 'Content-Type': 'text/plain' });
              response.write('début du flux');
              entered();
              await gate;
              return json({});
            });
          },
        }),
      );
      const address = await kernel.start({ port: 0 });

      const response = await fetch(`http://${address.host}:${address.port}/v1/bloque`);
      await started;
      await kernel.stop();

      expect(response.headers.get('connection')).toBe('keep-alive');
      await expect(response.text()).rejects.toThrow();
      expect(kernel.running).toBe(false);
      release();
    });

    it('ferme les flux d’événements ouverts sans attendre le délai d’arrêt', async () => {
      const kernel = track(
        createKernel({
          config: makeConfig(),
          shutdownTimeoutMs: 5000,
          routes: () => {
            Route.get('/activite', () => events(() => () => {}));
          },
        }),
      );
      const address = await kernel.start({ port: 0 });

      const response = await fetch(`http://${address.host}:${address.port}/v1/activite`);
      const startedAt = Date.now();
      await kernel.stop();

      expect(Date.now() - startedAt).toBeLessThan(1000);
      expect(await response.text()).toBe(': ok\n\n');
      expect(kernel.running).toBe(false);
    });

    it('peut redémarrer après un arrêt', async () => {
      const kernel = track(
        createKernel({
          config: makeConfig(),
          routes: () => {
            Route.get('/ping', () => json({ pong: true }));
          },
        }),
      );
      await kernel.start({ port: 0 });
      await kernel.stop();

      const address = await kernel.start({ port: 0 });
      const response = await fetch(`http://${address.host}:${address.port}/v1/ping`);

      expect(response.status).toBe(200);
    });
  });

  describe('routes d’état et de métriques', () => {
    const startKernel = async (): Promise<string> => {
      const kernel = track(
        createKernel({
          config: makeConfig(),
          routes: () => {
            Route.get('/ping', () => json({ pong: true }));
          },
        }),
      );
      const address = await kernel.start({ port: 0 });
      return `http://${address.host}:${address.port}`;
    };

    it('déclare des routes nommées dans la version par défaut', async () => {
      await startKernel();

      expect(Route.named('health')?.path).toBe('/v1/health');
      expect(Route.named('metrics')?.path).toBe('/v1/metrics');
    });

    it('répond 200 quand la base est joignable', async () => {
      const base = await startKernel();
      mockQuery.mockClear();

      const response = await fetch(`${base}/v1/health`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: 'ok', database: 'ok' });
      expect(mockQuery).toHaveBeenCalledWith('SELECT 1');
    });

    it('répond 503 au format d’erreur unique quand la base est injoignable', async () => {
      const base = await startKernel();
      mockQuery.mockRejectedValueOnce(new Error('connexion perdue'));

      const response = await fetch(`${base}/v1/health`);

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        error: { code: 'SERVICE_UNAVAILABLE', message: 'Base de données indisponible', details: null },
      });
    });

    it('expose les compteurs de requêtes, y compris les erreurs du routeur', async () => {
      const base = await startKernel();
      await (await fetch(`${base}/v1/ping`)).text();
      await (await fetch(`${base}/v1/ping`)).text();
      await (await fetch(`${base}/v1/inconnue`)).text();

      const response = await fetch(`${base}/v1/metrics`);
      const body: unknown = await response.json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        requests: { total: 3, inFlight: 1, byStatus: { '200': 2, '404': 1 } },
      });
    });

    it('remet les métriques à zéro à chaque démarrage', async () => {
      const kernel = track(createKernel({ config: makeConfig(), routes: () => {} }));
      const first = await kernel.start({ port: 0 });
      await (await fetch(`http://${first.host}:${first.port}/v1/health`)).text();
      await kernel.stop();

      const second = await kernel.start({ port: 0 });
      const response = await fetch(`http://${second.host}:${second.port}/v1/metrics`);

      expect(await response.json()).toMatchObject({ requests: { total: 0, inFlight: 1, byStatus: {} } });
    });
  });

  describe('suspend et resume', () => {
    const startPing = async (): Promise<{ kernel: Kernel; base: string }> => {
      const kernel = track(
        createKernel({
          config: makeConfig(),
          routes: () => {
            Route.get('/ping', () => json({ pong: true }));
          },
        }),
      );
      const address = await kernel.start({ port: 0 });
      return { kernel, base: `http://${address.host}:${address.port}` };
    };

    it('répond 503 au format d’erreur unique pendant la suspension, puis reprend', async () => {
      const { kernel, base } = await startPing();

      kernel.suspend();
      const suspended = await fetch(`${base}/v1/ping`);

      expect(kernel.suspended).toBe(true);
      expect(suspended.status).toBe(503);
      expect(suspended.headers.get('retry-after')).toBe('30');
      expect(await suspended.json()).toEqual({
        error: { code: 'SERVICE_UNAVAILABLE', message: 'Serveur suspendu, réessayez plus tard', details: null },
      });

      kernel.resume();
      const resumed = await fetch(`${base}/v1/ping`);

      expect(kernel.suspended).toBe(false);
      expect(resumed.status).toBe(200);
      expect(kernel.booted).toBe(true);
    });

    it('refuse de suspendre un serveur qui n’est pas démarré', () => {
      const kernel = track(createKernel({ config: makeConfig(), routes: () => {} }));

      expect(() => kernel.suspend()).toThrow("Le serveur n'est pas démarré");
      expect(kernel.suspended).toBe(false);
    });

    it('n’est plus suspendu après un arrêt puis un redémarrage', async () => {
      const { kernel } = await startPing();
      kernel.suspend();

      await kernel.stop();
      expect(kernel.suspended).toBe(false);

      const address = await kernel.start({ port: 0 });
      const response = await fetch(`http://${address.host}:${address.port}/v1/ping`);
      expect(response.status).toBe(200);
    });
  });

  describe('changeAddress', () => {
    it('déplace l’écoute sur un autre port sans fermer la base', async () => {
      const kernel = track(
        createKernel({
          config: makeConfig(),
          routes: () => {
            Route.get('/ping', () => json({ pong: true }));
          },
        }),
      );
      const first = await kernel.start({ port: 0 });
      expect(kernel.address).toEqual(first);

      const moved = await kernel.changeAddress({ port: 0 });

      expect(moved.host).toBe(first.host);
      expect(moved.port).not.toBe(first.port);
      expect(kernel.address).toEqual(moved);
      expect((await fetch(`http://${moved.host}:${moved.port}/v1/ping`)).status).toBe(200);
      await expect(fetch(`http://${first.host}:${first.port}/v1/ping`)).rejects.toThrow();
      expect(mockClose).not.toHaveBeenCalled();
      expect(mockCreatePool).toHaveBeenCalledTimes(1);
    });

    it('change d’adresse en gardant le port', async () => {
      const kernel = track(createKernel({ config: makeConfig(), routes: () => {} }));
      const first = await kernel.start({ port: 0 });

      const moved = await kernel.changeAddress({ host: 'localhost' });

      expect(moved).toEqual({ host: 'localhost', port: first.port });
    });

    it('revient sur l’ancienne adresse si la nouvelle est indisponible', async () => {
      const blocker = createServer();
      await new Promise<void>((resolve) => {
        blocker.listen(0, '127.0.0.1', resolve);
      });
      const busy = blocker.address();
      if (busy === null || typeof busy === 'string') {
        throw new Error('Adresse du serveur introuvable');
      }

      const kernel = track(
        createKernel({
          config: makeConfig(),
          routes: () => {
            Route.get('/ping', () => json({ pong: true }));
          },
        }),
      );
      const first = await kernel.start({ port: 0 });

      try {
        await expect(kernel.changeAddress({ port: busy.port })).rejects.toThrow('EADDRINUSE');
        expect(kernel.address).toEqual(first);
        expect((await fetch(`http://${first.host}:${first.port}/v1/ping`)).status).toBe(200);
      } finally {
        blocker.close();
      }
    });

    it('refuse de changer l’adresse d’un serveur qui n’est pas démarré', async () => {
      const kernel = track(createKernel({ config: makeConfig(), routes: () => {} }));

      await expect(kernel.changeAddress({ port: 4000 })).rejects.toThrow("Le serveur n'est pas démarré");
      expect(kernel.address).toBeNull();
    });
  });

  describe('stopOnSignals', () => {
    afterEach(() => {
      process.exitCode = undefined;
    });

    it('arrête le kernel au premier SIGTERM puis retire ses écouteurs', async () => {
      const before = process.listenerCount('SIGTERM');
      const beforeInt = process.listenerCount('SIGINT');
      const kernel = track(createKernel({ config: makeConfig(), routes: () => {} }));
      await kernel.start({ port: 0 });
      kernel.stopOnSignals();

      expect(process.listenerCount('SIGTERM')).toBe(before + 1);
      expect(process.listenerCount('SIGINT')).toBe(beforeInt + 1);
      process.emit('SIGTERM');

      await vi.waitFor(() => {
        expect(kernel.booted).toBe(false);
      });
      await vi.waitFor(() => {
        expect(process.exitCode).toBe(0);
      });
      expect(kernel.running).toBe(false);
      expect(process.listenerCount('SIGTERM')).toBe(before);
      expect(process.listenerCount('SIGINT')).toBe(beforeInt);
    });

    it('écoute uniquement les signaux demandés', async () => {
      const beforeTerm = process.listenerCount('SIGTERM');
      const beforeInt = process.listenerCount('SIGINT');
      const kernel = track(createKernel({ config: makeConfig(), routes: () => {} }));
      await kernel.start({ port: 0 });

      kernel.stopOnSignals(['SIGINT']);

      expect(process.listenerCount('SIGTERM')).toBe(beforeTerm);
      expect(process.listenerCount('SIGINT')).toBe(beforeInt + 1);
      process.emit('SIGINT');
      await vi.waitFor(() => {
        expect(kernel.running).toBe(false);
      });
      expect(process.listenerCount('SIGINT')).toBe(beforeInt);
    });

    it('signale un code de sortie 1 si l’arrêt échoue, après avoir fermé la base', async () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const kernel = createKernel({ config: makeConfig(), routes: () => {} });
      kernel.onStop(() => {
        throw new Error('hook cassé');
      });
      await kernel.start({ port: 0 });
      kernel.stopOnSignals();

      process.emit('SIGTERM');

      await vi.waitFor(() => {
        expect(process.exitCode).toBe(1);
      });
      expect(spy).toHaveBeenCalledWith(new Error('hook cassé'));
      expect(mockClose).toHaveBeenCalledOnce();
      expect(kernel.running).toBe(false);
      expect(kernel.booted).toBe(false);
      spy.mockRestore();
    });

    it('renvoie une fonction qui retire les écouteurs', () => {
      const before = process.listenerCount('SIGTERM');
      const kernel = createKernel({ config: makeConfig(), routes: () => {} });

      const remove = kernel.stopOnSignals();
      remove();

      expect(process.listenerCount('SIGTERM')).toBe(before);
    });
  });

  describe('WebSocket', () => {
    const upgrade = async (
      host: string,
      port: number,
      path: string,
    ): Promise<{ status: number; closePromise?: Promise<number> }> => {
      const { get } = await import('node:http');
      return new Promise((resolve, reject) => {
        const req = get(`http://${host}:${port}${path}`, {
          headers: {
            Connection: 'Upgrade',
            Upgrade: 'websocket',
            'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
            'Sec-WebSocket-Version': '13',
          },
        });
        req.once('error', reject);
        req.once('upgrade', (_res, socket) => {
          const closePromise = new Promise<number>((resClose) => {
            socket.on('data', (chunk: Buffer) => {
              if ((chunk[0] & 0x0f) === 0x8) {
                resClose(chunk.readUInt16BE(2));
                socket.end();
              }
            });
          });
          resolve({ status: 101, closePromise });
        });
        req.once('response', (res) => {
          res.resume();
          res.on('end', () => resolve({ status: res.statusCode ?? 0 }));
        });
      });
    };

    // Client qui reçoit la réponse et la fin de connexion du serveur, mais ne referme jamais la sienne
    // (allowHalfOpen), comme un client planté ou derrière un réseau coupé.
    const halfOpenUpgrade = async (
      host: string,
      port: number,
      path: string,
    ): Promise<{ status: string; socket: import('node:net').Socket }> => {
      const { connect } = await import('node:net');
      const socket = connect({ port, host, allowHalfOpen: true });
      socket.on('error', () => {});
      const status = await new Promise<string>((resolve) => {
        socket.once('data', (chunk: Buffer) => resolve(chunk.toString().split('\r\n')[0]));
        socket.write(
          [
            `GET ${path} HTTP/1.1`,
            'Host: localhost',
            'Upgrade: websocket',
            'Connection: Upgrade',
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
            'Sec-WebSocket-Version: 13',
            '',
            '',
          ].join('\r\n'),
        );
      });
      return { status, socket };
    };

    it('accepte les WebSockets après changeAddress, refuse pendant suspend, et ferme avec 1001 à stop', async () => {
      const kernel = track(
        createKernel({
          config: makeConfig(),
          routes: () => {
            Route.ws('/live', () => websocket(() => {}));
          },
        }),
      );

      const first = await kernel.start({ port: 0 });
      const second = await kernel.changeAddress({ port: 0 });
      expect(second.port).not.toBe(first.port);

      kernel.suspend();
      const suspendedRes = await upgrade(second.host, second.port, '/v1/live');
      expect(suspendedRes.status).toBe(503);

      kernel.resume();
      const connected = await upgrade(second.host, second.port, '/v1/live');
      expect(connected.status).toBe(101);

      await kernel.stop();
      expect(await connected.closePromise).toBe(1001);
    });

    it('s’arrête même si un client WebSocket ne referme jamais sa connexion', async () => {
      const kernel = track(
        createKernel({
          config: makeConfig(),
          routes: () => {
            Route.ws('/live', () => websocket(() => {}, { closeTimeoutMs: 50 }));
          },
        }),
      );
      const address = await kernel.start({ port: 0 });

      const tcp = await halfOpenUpgrade(address.host, address.port, '/v1/live');
      expect(tcp.status).toBe('HTTP/1.1 101 Switching Protocols');

      // Sans délai de fermeture, stop() resterait bloqué et le test dépasserait son délai.
      await kernel.stop();
      expect(kernel.address).toBeNull();
      tcp.socket.destroy();
    });

    it('s’arrête même si un client dont la mise à niveau est refusée ne referme jamais sa connexion', async () => {
      const kernel = track(
        createKernel({
          config: makeConfig(),
          routes: () => {
            Route.ws('/live', () => websocket(() => {}));
          },
        }),
      );
      const address = await kernel.start({ port: 0 });

      const notFound = await halfOpenUpgrade(address.host, address.port, '/v1/inconnue');
      expect(notFound.status).toBe('HTTP/1.1 404 Not Found');
      kernel.suspend();
      const suspended = await halfOpenUpgrade(address.host, address.port, '/v1/live');
      expect(suspended.status).toBe('HTTP/1.1 503 Service Unavailable');

      await kernel.stop();
      expect(kernel.address).toBeNull();
      notFound.socket.destroy();
      suspended.socket.destroy();
    });
  });
});
