import { describe, expect, it } from 'vitest';
import { json } from '../../src/http/response.ts';
import type { RouteDefinition, RouteNode } from '../../src/routing/router.ts';
import { addRoute, createRouteNode, findRoute } from '../../src/routing/router.ts';

const controller = () => json(null);

const createTree = (routes: string[][]): RouteNode => {
  const root = createRouteNode();
  for (const [method, path] of routes) {
    addRoute(root, { method, path, version: 'v1', controller, name: null, middlewares: [] });
  }
  return root;
};

const pathOf = (route: RouteDefinition | null): string | null => {
  if (route === null) {
    return null;
  }
  return route.path;
};

describe('findRoute', () => {
  it('trouve une route statique', () => {
    const root = createTree([['GET', '/api/tasks']]);

    const match = findRoute(root, 'GET', '/api/tasks');

    expect(pathOf(match.route)).toBe('/api/tasks');
    expect(match.params).toEqual({});
  });

  it('trouve la route racine', () => {
    const root = createTree([['GET', '/']]);

    expect(pathOf(findRoute(root, 'GET', '/').route)).toBe('/');
  });

  it('transmet les paramètres de chemin', () => {
    const root = createTree([['GET', '/users/{userId}/articles/{articleId}']]);

    const match = findRoute(root, 'GET', '/users/7/articles/42');

    expect(match.params).toEqual({ userId: '7', articleId: '42' });
  });

  it('fait passer la route statique avant la dynamique, même déclarée après', () => {
    const root = createTree([
      ['GET', '/api/tasks/{id}'],
      ['GET', '/api/tasks/health'],
    ]);

    expect(pathOf(findRoute(root, 'GET', '/api/tasks/health').route)).toBe('/api/tasks/health');
    expect(pathOf(findRoute(root, 'GET', '/api/tasks/42').route)).toBe('/api/tasks/{id}');
  });

  it('revient sur la route dynamique si la statique ne mène nulle part', () => {
    const root = createTree([
      ['GET', '/users/me/settings'],
      ['GET', '/users/{id}/posts'],
    ]);

    const match = findRoute(root, 'GET', '/users/me/posts');

    expect(pathOf(match.route)).toBe('/users/{id}/posts');
    expect(match.params).toEqual({ id: 'me' });
  });

  it('distingue deux paramètres de noms différents au même endroit', () => {
    const root = createTree([
      ['GET', '/users/{id}/posts'],
      ['GET', '/users/{userId}/friends'],
    ]);

    expect(findRoute(root, 'GET', '/users/3/posts').params).toEqual({ id: '3' });
    expect(findRoute(root, 'GET', '/users/3/friends').params).toEqual({ userId: '3' });
  });

  it('gère une extension fixe', () => {
    const root = createTree([['GET', '/exports/{nom}.json']]);

    expect(findRoute(root, 'GET', '/exports/rapport.json').params).toEqual({ nom: 'rapport' });
    expect(findRoute(root, 'GET', '/exports/rapport.xml').route).toBeNull();
  });

  it('gère une fin de chemin entière', () => {
    const root = createTree([['GET', '/files/{chemin*}']]);

    expect(findRoute(root, 'GET', '/files/avatars/2026/photo.png').params).toEqual({ chemin: 'avatars/2026/photo.png' });
    expect(findRoute(root, 'GET', '/files').route).toBeNull();
    expect(findRoute(root, 'GET', '/files/').route).toBeNull();
    expect(findRoute(root, 'GET', '/files/a//b').route).toBeNull();
  });

  it('refuse un segment vide pour un paramètre', () => {
    const root = createTree([['GET', '/api/tasks/{id}']]);

    expect(findRoute(root, 'GET', '/api/tasks/').route).toBeNull();
    expect(findRoute(root, 'GET', '/api/tasks//').route).toBeNull();
  });

  it('décode les paramètres', () => {
    const root = createTree([['GET', '/search/{q}']]);

    expect(findRoute(root, 'GET', '/search/caf%C3%A9').params).toEqual({ q: 'café' });
  });

  it('renvoie un 404 si aucun chemin ne correspond', () => {
    const root = createTree([['GET', '/users/{id}']]);

    expect(findRoute(root, 'GET', '/articles')).toEqual({ route: null, params: {}, allowed: [] });
    expect(findRoute(root, 'GET', '/users')).toEqual({ route: null, params: {}, allowed: [] });
    expect(findRoute(root, 'GET', '/users/42/extra')).toEqual({ route: null, params: {}, allowed: [] });
  });

  it('renvoie un 404 si le chemin est mal encodé', () => {
    const root = createTree([['GET', '/files/{nom}']]);

    expect(findRoute(root, 'GET', '/files/%E0')).toEqual({ route: null, params: {}, allowed: [] });
  });

  it('renvoie un 405 avec les méthodes autorisées', () => {
    const root = createTree([
      ['GET', '/api/tasks'],
      ['POST', '/api/tasks'],
    ]);

    expect(findRoute(root, 'DELETE', '/api/tasks')).toEqual({ route: null, params: {}, allowed: ['GET', 'POST'] });
  });

  it('ne dépend pas du nombre de routes déclarées', () => {
    const routes: string[][] = [];
    for (let index = 0; index < 1000; index++) {
      routes.push(['GET', `/route${index}/{id}`]);
    }
    const root = createTree(routes);

    expect(root.statics.size).toBe(1000);
    expect(findRoute(root, 'GET', '/route999/5').params).toEqual({ id: '5' });
  });
});

describe('paramètres différents au même niveau', () => {
  it('crée une branche par paramètre ; entre deux routes dynamiques, la première déclarée l’emporte', () => {
    const root = createTree([
      ['GET', '/users/{slug}.json'],
      ['GET', '/users/{id}'],
    ]);

    expect(root.statics.get('users')?.params).toHaveLength(2);
    expect(findRoute(root, 'GET', '/users/hugo.json').params).toEqual({ slug: 'hugo' });
    expect(findRoute(root, 'GET', '/users/42').params).toEqual({ id: '42' });
  });

  it('réutilise la branche d’un paramètre partagé par plusieurs routes', () => {
    const root = createTree([
      ['GET', '/users/{id}'],
      ['DELETE', '/users/{id}'],
      ['GET', '/users/{id}/articles'],
    ]);

    expect(root.statics.get('users')?.params).toHaveLength(1);
    expect(findRoute(root, 'DELETE', '/users/7').params).toEqual({ id: '7' });
    expect(pathOf(findRoute(root, 'GET', '/users/7/articles').route)).toBe('/users/{id}/articles');
  });

  it('réutilise la branche d’une fin de chemin partagée par plusieurs méthodes', () => {
    const root = createTree([
      ['GET', '/files/{path*}'],
      ['DELETE', '/files/{path*}'],
    ]);

    expect(findRoute(root, 'DELETE', '/files/a/b.png').params).toEqual({ path: 'a/b.png' });
    expect(findRoute(root, 'POST', '/files/a.png').allowed).toEqual(['GET', 'DELETE']);
  });
});
