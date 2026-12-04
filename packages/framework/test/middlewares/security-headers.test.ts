import { createServer } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../../src/routing/pipeline.ts';
import { json } from '../../src/http/response.ts';
import { Route } from '../../src/routing/routes.ts';
import { securityHeaders } from '../../src/middlewares/security-headers.ts';

const headers = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
};

const callServer = async (path: string): Promise<Response> => {
  const server = createServer((request, response) => handleRequest(request, response, [securityHeaders(headers)], true));
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });

  try {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Adresse du serveur introuvable');
    }
    const result = await fetch(`http://127.0.0.1:${address.port}${path}`);
    await result.text();
    return result;
  } finally {
    server.close();
  }
};

describe('securityHeaders', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    Route.clear();
    vi.restoreAllMocks();
  });

  it('ajoute les en-têtes à une réponse normale', async () => {
    Route.get('/users', () => json({ ok: true }));

    const result = await callServer('/v1/users');

    expect(result.status).toBe(200);
    expect(result.headers.get('x-content-type-options')).toBe('nosniff');
    expect(result.headers.get('x-frame-options')).toBe('DENY');
  });

  it('ajoute les en-têtes à une réponse 404', async () => {
    const result = await callServer('/v1/inconnue');

    expect(result.status).toBe(404);
    expect(result.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('ajoute les en-têtes à une réponse d\'erreur', async () => {
    Route.get('/boom', () => {
      throw new Error('panne');
    });

    const result = await callServer('/v1/boom');

    expect(result.status).toBe(500);
    expect(result.headers.get('x-frame-options')).toBe('DENY');
  });
});
