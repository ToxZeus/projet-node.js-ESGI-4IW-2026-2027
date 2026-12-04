import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { signToken } from '../../src/auth/auth.ts';
import { authenticate, requireRole } from '../../src/middlewares/auth-middleware.ts';
import { handleRequest } from '../../src/routing/pipeline.ts';
import { json } from '../../src/http/response.ts';
import { Route } from '../../src/routing/routes.ts';

interface Result {
  status: number;
  body: unknown;
}

const secret = 'secret-de-test';

const callServer = async (path: string, headers: Record<string, string>): Promise<Result> => {
  const server = createServer((request, response) => handleRequest(request, response, [], true));
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });

  try {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Adresse du serveur introuvable');
    }
    const result = await fetch(`http://127.0.0.1:${address.port}${path}`, { headers });
    return {
      status: result.status,
      body: await result.json(),
    };
  } finally {
    server.close();
  }
};

const bearer = (token: string): Record<string, string> => {
  return { Authorization: `Bearer ${token}` };
};

describe('authenticate', () => {
  afterEach(() => {
    Route.clear();
  });

  it('met l\'utilisateur du jeton dans le contexte', async () => {
    Route.get('/me', ({ user }) => json(user)).middleware(authenticate(secret));
    const token = signToken({ userId: 7, role: 'user' }, secret, 60);

    const result = await callServer('/v1/me', bearer(token));

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ userId: 7, role: 'user' });
  });

  it('renvoie 401 sans jeton', async () => {
    Route.get('/me', () => json({ ok: true })).middleware(authenticate(secret));

    const result = await callServer('/v1/me', {});

    expect(result.status).toBe(401);
    expect(result.body).toEqual({ error: { code: 'UNAUTHORIZED', message: 'Jeton absent', details: null } });
  });

  it('renvoie 401 sans le mot Bearer', async () => {
    Route.get('/me', () => json({ ok: true })).middleware(authenticate(secret));
    const token = signToken({ userId: 7, role: 'user' }, secret, 60);

    const result = await callServer('/v1/me', { Authorization: token });

    expect(result.status).toBe(401);
  });

  it('renvoie 401 avec un autre mot que Bearer', async () => {
    Route.get('/me', () => json({ ok: true })).middleware(authenticate(secret));
    const token = signToken({ userId: 7, role: 'user' }, secret, 60);

    const result = await callServer('/v1/me', { Authorization: `Basic ${token}` });

    expect(result.status).toBe(401);
  });

  it('renvoie 401 avec le mot Bearer seul', async () => {
    Route.get('/me', () => json({ ok: true })).middleware(authenticate(secret));

    const result = await callServer('/v1/me', { Authorization: 'Bearer' });

    expect(result.status).toBe(401);
    expect(result.body).toEqual({ error: { code: 'UNAUTHORIZED', message: 'Jeton absent', details: null } });
  });

  it('renvoie 401 avec un jeton expiré', async () => {
    Route.get('/me', () => json({ ok: true })).middleware(authenticate(secret));
    const token = signToken({ userId: 7, role: 'user' }, secret, -10);

    const result = await callServer('/v1/me', bearer(token));

    expect(result.status).toBe(401);
    expect(result.body).toEqual({ error: { code: 'UNAUTHORIZED', message: 'Jeton invalide ou expiré', details: null } });
  });

  it('renvoie 401 avec un jeton signé par un autre secret', async () => {
    Route.get('/me', () => json({ ok: true })).middleware(authenticate(secret));
    const token = signToken({ userId: 7, role: 'user' }, 'autre-secret', 60);

    const result = await callServer('/v1/me', bearer(token));

    expect(result.status).toBe(401);
  });

  it('renvoie 401 avec un jeton illisible', async () => {
    Route.get('/me', () => json({ ok: true })).middleware(authenticate(secret));

    const result = await callServer('/v1/me', bearer('nimportequoi'));

    expect(result.status).toBe(401);
  });
});

describe('requireRole', () => {
  afterEach(() => {
    Route.clear();
  });

  it('laisse passer le bon rôle', async () => {
    Route.get('/admin', () => json({ ok: true })).middleware(authenticate(secret), requireRole('admin'));
    const token = signToken({ userId: 1, role: 'admin' }, secret, 60);

    const result = await callServer('/v1/admin', bearer(token));

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ok: true });
  });

  it('renvoie 403 avec un jeton valide mais un autre rôle', async () => {
    Route.get('/admin', () => json({ ok: true })).middleware(authenticate(secret), requireRole('admin'));
    const token = signToken({ userId: 7, role: 'user' }, secret, 60);

    const result = await callServer('/v1/admin', bearer(token));

    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: { code: 'FORBIDDEN', message: 'Rôle insuffisant', details: null } });
  });

  it('renvoie 401 si aucun utilisateur n\'est connecté', async () => {
    Route.get('/admin', () => json({ ok: true })).middleware(requireRole('admin'));

    const result = await callServer('/v1/admin', {});

    expect(result.status).toBe(401);
  });
});
