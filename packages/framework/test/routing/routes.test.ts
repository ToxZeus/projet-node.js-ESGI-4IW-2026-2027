import { afterEach, describe, expect, it } from 'vitest';
import { json } from '../../src/http/response.ts';
import type { Middleware } from '../../src/routing/router.ts';
import { Route } from '../../src/routing/routes.ts';

const controller = () => json(null);

const auth: Middleware = async (_ctx, next) => {
  await next();
};

const admin: Middleware = async (_ctx, next) => {
  await next();
};

const log: Middleware = async (_ctx, next) => {
  await next();
};

describe('Route', () => {
  afterEach(() => {
    Route.clear();
  });

  it('déclare une route et la retrouve', () => {
    Route.get('/api/tasks', controller);

    const match = Route.find('GET', '/v1/api/tasks');

    expect(match.route?.path).toBe('/v1/api/tasks');
    expect(match.route?.controller).toBe(controller);
  });

  it('déclare une route pour chaque méthode', () => {
    Route.get('/tasks', controller);
    Route.post('/tasks', controller);
    Route.put('/tasks', controller);
    Route.patch('/tasks', controller);
    Route.delete('/tasks', controller);

    expect(Route.find('OPTIONS', '/v1/tasks').allowed).toEqual(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
  });

  it('nomme une route', () => {
    Route.get('/users/{id}', controller).name('users.show');

    expect(Route.named('users.show')?.path).toBe('/v1/users/{id}');
  });

  it('refuse un nom déjà utilisé', () => {
    Route.get('/users', controller).name('users');

    expect(() => Route.get('/members', controller).name('users')).toThrow('Nom de route déjà utilisé : users');
  });

  it('ajoute des middlewares à une route', () => {
    Route.get('/profile', controller).middleware(auth, log);

    expect(Route.find('GET', '/v1/profile').route?.middlewares).toEqual([auth, log]);
  });

  it('accepte une route sans middleware', () => {
    Route.get('/health', controller);

    expect(Route.find('GET', '/v1/health').route?.middlewares).toEqual([]);
  });

  it('applique le préfixe, les middlewares et le nom d’un groupe', () => {
    Route.group({ prefix: '/admin', middlewares: [auth], name: 'admin.' }, () => {
      Route.get('/users', controller).name('users');
    });

    const route = Route.named('admin.users');

    expect(route?.path).toBe('/v1/admin/users');
    expect(route?.middlewares).toEqual([auth]);
  });

  it('imbrique les groupes du plus externe au plus interne', () => {
    Route.group({ prefix: '/api', middlewares: [auth], name: 'api.' }, () => {
      Route.group({ prefix: '/admin', middlewares: [admin], name: 'admin.' }, () => {
        Route.get('/users', controller).name('users').middleware(log);
      });
    });

    const route = Route.named('api.admin.users');

    expect(route?.path).toBe('/v1/api/admin/users');
    expect(route?.middlewares).toEqual([auth, admin, log]);
  });

  it('accepte un groupe sans option', () => {
    Route.group({}, () => {
      Route.get('/tasks', controller).name('tasks');
    });

    expect(Route.named('tasks')?.path).toBe('/v1/tasks');
  });

  it('donne le chemin du groupe à la route /', () => {
    Route.group({ prefix: '/admin' }, () => {
      Route.get('/', controller);
    });

    expect(Route.find('GET', '/v1/admin').route?.path).toBe('/v1/admin');
  });

  it('ne garde pas le groupe après son callback', () => {
    Route.group({ prefix: '/admin' }, () => {
      Route.get('/users', controller);
    });
    Route.get('/users', controller);

    expect(Route.find('GET', '/v1/users').route?.path).toBe('/v1/users');
  });

  it('se vide complètement', () => {
    Route.setDefaultVersion('v2');
    Route.get('/users', controller).name('users');

    Route.clear();

    expect(Route.find('GET', '/v2/users').route).toBeNull();
    expect(Route.named('users')).toBeUndefined();
    expect(() => Route.get('/users', controller).name('users')).not.toThrow();
    expect(Route.named('users')?.path).toBe('/v1/users');
  });
});

describe('Route et les versions', () => {
  afterEach(() => {
    Route.clear();
  });

  it('sert une route sans version dans la version par défaut', () => {
    Route.get('/users', controller);

    expect(Route.find('GET', '/v1/users').route?.version).toBe('v1');
    expect(Route.find('GET', '/users').route).toBeNull();
  });

  it('déclare une route dans la version d’un groupe', () => {
    Route.group({ version: 'v2' }, () => {
      Route.get('/users', controller);
    });

    expect(Route.find('GET', '/v2/users').route?.version).toBe('v2');
    expect(Route.find('GET', '/v1/users').route).toBeNull();
  });

  it('fait vivre deux versions de la même route côte à côte', () => {
    const listV1 = () => json([{ id: 1 }]);
    const listV2 = () => json([{ id: 1, author: 'Ana' }]);

    Route.group({ version: 'v1', name: 'v1.' }, () => {
      Route.get('/journeys', listV1).name('journeys.index');
    });
    Route.group({ version: 'v2', name: 'v2.' }, () => {
      Route.get('/journeys', listV2).name('journeys.index');
    });

    expect(Route.find('GET', '/v1/journeys').route?.controller).toBe(listV1);
    expect(Route.find('GET', '/v2/journeys').route?.controller).toBe(listV2);
    expect(Route.named('v1.journeys.index')?.path).toBe('/v1/journeys');
    expect(Route.named('v2.journeys.index')?.path).toBe('/v2/journeys');
  });

  it('garde la version d’un groupe parent dans un groupe enfant', () => {
    Route.group({ version: 'v2' }, () => {
      Route.group({ prefix: '/admin' }, () => {
        Route.get('/users', controller);
      });
    });

    expect(Route.find('GET', '/v2/admin/users').route?.version).toBe('v2');
  });

  it('change la version par défaut', () => {
    Route.setDefaultVersion('v2');
    Route.get('/users', controller);

    expect(Route.find('GET', '/v2/users').route?.version).toBe('v2');
  });
});
