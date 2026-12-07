import { createServer } from 'node:http';
import { bareContext } from '../helpers/fake-request.ts';
import { afterEach, describe, expect, it } from 'vitest';
import { jsonBody } from '../../src/http/body.ts';
import { handleRequest } from '../../src/routing/pipeline.ts';
import { json } from '../../src/http/response.ts';
import { Route } from '../../src/routing/routes.ts';

interface Result {
  status: number;
  body: unknown;
}

const callServer = async (body: string, contentType: string): Promise<Result> => {
  const server = createServer((request, response) => handleRequest(request, response, [jsonBody(10)], true));
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });

  try {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Adresse du serveur introuvable');
    }
    const result = await fetch(`http://127.0.0.1:${address.port}/v1/echo`, {
      method: 'POST',
      headers: { 'Content-Type': contentType },
      body,
    });
    return {
      status: result.status,
      body: await result.json(),
    };
  } finally {
    server.close();
  }
};

describe('jsonBody', () => {
  afterEach(() => {
    Route.clear();
  });

  it('met le JSON reçu dans le contexte', async () => {
    Route.post('/echo', ({ body }) => json({ body }));

    const result = await callServer('{"a":1}', 'application/json');

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ body: { a: 1 } });
  });

  it('accepte un corps de la taille limite', async () => {
    Route.post('/echo', ({ body }) => json({ body }));

    const result = await callServer('"12345678"', 'application/json');

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ body: '12345678' });
  });

  it('renvoie 413 au-delà de la taille limite', async () => {
    Route.post('/echo', ({ body }) => json({ body }));

    const result = await callServer('"123456789"', 'application/json');

    expect(result.status).toBe(413);
    expect(result.body).toEqual({
      error: { code: 'PAYLOAD_TOO_LARGE', message: 'Corps de requête trop volumineux', details: null },
    });
  });

  it('compte les octets et non les caractères', async () => {
    Route.post('/echo', ({ body }) => json({ body }));

    const result = await callServer('"ééééé"', 'application/json');

    expect(result.status).toBe(413);
  });

  it('renvoie 400 si le JSON est invalide', async () => {
    Route.post('/echo', ({ body }) => json({ body }));

    const result = await callServer('{a:1}', 'application/json');

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: { code: 'INVALID_JSON', message: 'JSON invalide', details: null } });
  });

  it('laisse le corps à null s\'il est vide', async () => {
    Route.post('/echo', ({ body }) => json({ body }));

    const result = await callServer('', 'application/json');

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ body: null });
  });

  it('ne lit pas un corps qui n\'est pas du JSON', async () => {
    Route.post('/echo', ({ body }) => json({ body }));

    const result = await callServer('{"a":1}', 'text/plain');

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ body: null });
  });
});

describe('jsonBody sans Content-Type', () => {
  it('laisse passer une requête sans en-tête Content-Type, sans lire le corps', async () => {
    const ctx = bareContext();
    let called = false;

    await jsonBody(100)(ctx, async () => {
      called = true;
    });

    expect(called).toBe(true);
    expect(ctx.body).toBeNull();
  });
});
