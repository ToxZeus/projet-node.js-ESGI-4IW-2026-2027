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
import { json } from '../../src/http/response.ts';
import type { Kernel } from '../../src/kernel/kernel.ts';
import { createKernel } from '../../src/kernel/kernel.ts';
import type { Middleware } from '../../src/routing/router.ts';
import { Route } from '../../src/routing/routes.ts';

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
});
