import { afterEach, describe, expect, it } from 'vitest';
import { json } from './response.ts';
import type { Middleware } from './router.ts';
import { Route } from './routes.ts';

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

    const match = Route.find('GET', '/api/tasks');

    expect(match.route?.path).toBe('/api/tasks');
    expect(match.route?.controller).toBe(controller);
  });

  it('déclare une route pour chaque méthode', () => {
    Route.get('/tasks', controller);
    Route.post('/tasks', controller);
    Route.put('/tasks', controller);
    Route.patch('/tasks', controller);
    Route.delete('/tasks', controller);

    expect(Route.find('OPTIONS', '/tasks').allowed).toEqual(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
  });

  it('nomme une route', () => {
    Route.get('/users/{id}', controller).name('users.show');

    expect(Route.named('users.show')?.path).toBe('/users/{id}');
  });

  it('refuse un nom déjà utilisé', () => {
    Route.get('/users', controller).name('users');

    expect(() => Route.get('/members', controller).name('users')).toThrow('Nom de route déjà utilisé : users');
  });

  it('ajoute des middlewares à une route', () => {
    Route.get('/profile', controller).middleware(auth, log);

    expect(Route.find('GET', '/profile').route?.middlewares).toEqual([auth, log]);
  });

  it('accepte une route sans middleware', () => {
    Route.get('/health', controller);

    expect(Route.find('GET', '/health').route?.middlewares).toEqual([]);
  });

  it('applique le préfixe, les middlewares et le nom d’un groupe', () => {
    Route.group({ prefix: '/admin', middlewares: [auth], name: 'admin.' }, () => {
      Route.get('/users', controller).name('users');
    });

    const route = Route.named('admin.users');

    expect(route?.path).toBe('/admin/users');
    expect(route?.middlewares).toEqual([auth]);
  });

  it('imbrique les groupes du plus externe au plus interne', () => {
    Route.group({ prefix: '/api', middlewares: [auth], name: 'api.' }, () => {
      Route.group({ prefix: '/admin', middlewares: [admin], name: 'admin.' }, () => {
        Route.get('/users', controller).name('users').middleware(log);
      });
    });

    const route = Route.named('api.admin.users');

    expect(route?.path).toBe('/api/admin/users');
    expect(route?.middlewares).toEqual([auth, admin, log]);
  });

  it('accepte un groupe sans option', () => {
    Route.group({}, () => {
      Route.get('/tasks', controller).name('tasks');
    });

    expect(Route.named('tasks')?.path).toBe('/tasks');
  });

  it('donne le chemin du groupe à la route /', () => {
    Route.group({ prefix: '/admin' }, () => {
      Route.get('/', controller);
    });

    expect(Route.find('GET', '/admin').route?.path).toBe('/admin');
  });

  it('ne garde pas le groupe après son callback', () => {
    Route.group({ prefix: '/admin' }, () => {
      Route.get('/users', controller);
    });
    Route.get('/users', controller);

    expect(Route.find('GET', '/users').route?.path).toBe('/users');
  });

  it('se vide complètement', () => {
    Route.get('/users', controller).name('users');

    Route.clear();

    expect(Route.find('GET', '/users').route).toBeNull();
    expect(Route.named('users')).toBeUndefined();
    expect(() => Route.get('/users', controller).name('users')).not.toThrow();
  });
});
