import { createServer } from 'node:http';
import { bareContext } from '../helpers/fake-request.ts';
import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../../src/routing/pipeline.ts';
import type { RateLimiter } from '../../src/middlewares/rate-limit.ts';
import { createRateLimiter } from '../../src/middlewares/rate-limit.ts';
import { json } from '../../src/http/response.ts';
import { Route } from '../../src/routing/routes.ts';
import { trustProxy } from '../../src/middlewares/trust-proxy.ts';

let server: Server;
let limiter: RateLimiter;
let port = 0;

const start = async (max: number, windowMs: number): Promise<void> => {
  limiter = createRateLimiter(max, windowMs);
  server = createServer((request, response) => handleRequest(request, response, [limiter.middleware], true));
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Adresse du serveur introuvable');
  }
  port = address.port;
};

const call = async (): Promise<Response> => {
  const result = await fetch(`http://127.0.0.1:${port}/v1/users`);
  await result.text();
  return result;
};

const wait = (ms: number): Promise<void> => {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

describe('createRateLimiter', () => {
  beforeEach(() => {
    Route.get('/users', () => json({ ok: true }));
  });

  afterEach(() => {
    limiter.stop();
    server.close();
    Route.clear();
    vi.restoreAllMocks();
  });

  it('laisse passer les requêtes sous la limite', async () => {
    await start(2, 60000);

    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(200);
  });

  it('renvoie 429 avec Retry-After au-delà de la limite', async () => {
    await start(2, 60000);
    await call();
    await call();

    const result = await fetch(`http://127.0.0.1:${port}/v1/users`);

    expect(result.status).toBe(429);
    expect(result.headers.get('retry-after')).toBe('60');
    expect(await result.json()).toEqual({
      error: { code: 'TOO_MANY_REQUESTS', message: 'Trop de requêtes', details: null },
    });
  });

  it('accepte de nouveau une requête quand la plus ancienne sort de la fenêtre', async () => {
    await start(1, 100);
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(429);

    await wait(150);

    expect((await call()).status).toBe(200);
  });

  it('fait glisser la fenêtre requête par requête', async () => {
    await start(2, 300);
    await call();
    await wait(180);
    await call();
    await wait(180);

    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(429);
  });

  it('ne compte pas les requêtes refusées', async () => {
    await start(1, 200);
    await call();
    await wait(120);
    expect((await call()).status).toBe(429);

    await wait(120);

    expect((await call()).status).toBe(200);
  });

  it('nettoie toutes les minuteries à l\'arrêt', async () => {
    await start(5, 60000);
    await call();
    await call();
    await call();
    const spy = vi.spyOn(globalThis, 'clearTimeout');

    limiter.stop();

    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('oublie les minuteries déjà terminées', async () => {
    await start(5, 100);
    await call();
    await wait(150);
    const spy = vi.spyOn(globalThis, 'clearTimeout');

    limiter.stop();

    expect(spy).not.toHaveBeenCalled();
  });
});

describe('rate limit sans adresse IP', () => {
  it('regroupe les requêtes sans adresse sous une même clé', async () => {
    const limiter = createRateLimiter(1, 60_000);
    let calls = 0;
    const next = async (): Promise<void> => {
      calls += 1;
    };

    await limiter.middleware(bareContext(), next);
    const blocked = bareContext();
    await limiter.middleware(blocked, next);
    limiter.stop();

    expect(calls).toBe(1);
    expect(blocked.response.statusCode).toBe(429);
  });
});

describe('rate limit derrière un reverse proxy', () => {
  afterEach(() => {
    Route.clear();
  });

  const serve = async (enabled: boolean): Promise<{ call: (forwardedFor: string) => Promise<number>; close: () => void }> => {
    Route.get('/users', () => json({ ok: true }));
    const proxyLimiter = createRateLimiter(1, 60_000);
    const proxyServer = createServer((request, response) =>
      handleRequest(request, response, [trustProxy(enabled), proxyLimiter.middleware], true),
    );
    await new Promise<void>((resolve) => {
      proxyServer.listen(0, '127.0.0.1', resolve);
    });
    const address = proxyServer.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Adresse du serveur introuvable');
    }
    return {
      call: async (forwardedFor) => {
        const result = await fetch(`http://127.0.0.1:${address.port}/v1/users`, { headers: { 'X-Forwarded-For': forwardedFor } });
        await result.text();
        return result.status;
      },
      close: () => {
        proxyLimiter.stop();
        proxyServer.close();
      },
    };
  };

  it('compte chaque client séparément quand le proxy est de confiance', async () => {
    const { call, close } = await serve(true);
    try {
      expect(await call('203.0.113.1')).toBe(200);
      expect(await call('203.0.113.2')).toBe(200);
      expect(await call('203.0.113.1')).toBe(429);
      // Le client ne peut pas changer de quota en ajoutant une fausse adresse devant celle écrite par le proxy.
      expect(await call('198.51.100.9, 203.0.113.2')).toBe(429);
    } finally {
      close();
    }
  });

  it("ignore X-Forwarded-For sans proxy de confiance : l'en-tête ne contourne pas la limite", async () => {
    const { call, close } = await serve(false);
    try {
      expect(await call('203.0.113.1')).toBe(200);
      expect(await call('203.0.113.2')).toBe(429);
    } finally {
      close();
    }
  });
});
