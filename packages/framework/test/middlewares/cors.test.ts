import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { cors } from '../../src/middlewares/cors.ts';
import { json } from '../../src/http/response.ts';
import { handleRequest } from '../../src/routing/pipeline.ts';
import { Route } from '../../src/routing/routes.ts';

interface Result {
  status: number;
  headers: Headers;
  body: unknown;
}

const callServer = async (
  enabled: boolean,
  allowedOrigins: string[],
  method: string,
  origin?: string,
): Promise<Result> => {
  const server = createServer((req, res) => handleRequest(req, res, [cors(enabled, allowedOrigins)], true));
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });

  try {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Adresse du serveur introuvable');
    }
    const headers: Record<string, string> = {};
    if (origin !== undefined) {
      headers.Origin = origin;
    }
    const response = await fetch(`http://127.0.0.1:${address.port}/v1/ping`, { method, headers });
    const text = await response.text();
    return {
      status: response.status,
      headers: response.headers,
      body: text === '' ? null : JSON.parse(text),
    };
  } finally {
    server.close();
  }
};

describe('cors', () => {
  afterEach(() => {
    Route.clear();
  });

  it('laisse passer sans en-tête CORS si désactivé', async () => {
    Route.get('/ping', () => json({ ok: true }));

    const result = await callServer(false, ['http://localhost:5173'], 'GET', 'http://evil.com');

    expect(result.status).toBe(200);
    expect(result.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('laisse passer une requête sans en-tête Origin', async () => {
    Route.get('/ping', () => json({ ok: true }));

    const result = await callServer(true, ['http://localhost:5173'], 'GET');

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ok: true });
  });

  it('refuse explicitement avec 403 une origine non autorisée', async () => {
    Route.get('/ping', () => json({ ok: true }));

    const result = await callServer(true, ['http://localhost:5173'], 'GET', 'http://evil.com');

    expect(result.status).toBe(403);
    expect(result.body).toEqual({
      error: { code: 'CORS_FORBIDDEN', message: 'Origine non autorisée', details: null },
    });
  });

  it('ajoute les en-têtes CORS pour une origine autorisée', async () => {
    Route.get('/ping', () => json({ ok: true }));

    const result = await callServer(true, ['http://localhost:5173'], 'GET', 'http://localhost:5173');

    expect(result.status).toBe(200);
    expect(result.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(result.headers.get('vary')).toBe('Origin');
  });

  it('répond 204 au préflight OPTIONS pour une origine autorisée', async () => {
    Route.get('/ping', () => json({ ok: true }));

    const result = await callServer(true, ['http://localhost:5173'], 'OPTIONS', 'http://localhost:5173');

    expect(result.status).toBe(204);
    expect(result.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(result.headers.get('access-control-allow-methods')).toContain('OPTIONS');
  });
});
