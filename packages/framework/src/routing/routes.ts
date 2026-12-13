import type { Controller, Middleware, RouteDefinition, RouteMatch } from './router.ts';
import { addRoute, createRouteNode, findRoute } from './router.ts';
import type { UrlParams, UrlQuery } from './url.ts';
import { buildUrl } from './url.ts';

export interface GroupOptions {
  prefix?: string;
  middlewares?: Middleware[];
  name?: string;
  version?: string;
}

export interface PendingRoute {
  name: (value: string) => PendingRoute;
  middleware: (...middlewares: Middleware[]) => PendingRoute;
}

interface Group {
  prefix: string;
  middlewares: Middleware[];
  name: string;
  version: string;
}

let root = createRouteNode();
let names = new Map<string, RouteDefinition>();
let groups: Group[] = [];
let defaultVersion = 'v1';

const joinPath = (prefix: string, path: string): string => {
  const joined = prefix + path;
  if (joined.length > 1 && joined.endsWith('/')) {
    return joined.slice(0, -1);
  }
  return joined;
};

const register = (method: string, path: string, controller: Controller): PendingRoute => {
  let prefix = '';
  let namePrefix = '';
  let version = defaultVersion;
  const middlewares: Middleware[] = [];

  for (const group of groups) {
    prefix += group.prefix;
    namePrefix += group.name;
    middlewares.push(...group.middlewares);
    if (group.version !== '') {
      version = group.version;
    }
  }

  const route: RouteDefinition = {
    method,
    path: joinPath(`/${version}${prefix}`, path),
    version,
    controller,
    name: null,
    middlewares,
  };
  addRoute(root, route);

  const pending: PendingRoute = {
    name: (value) => {
      const fullName = namePrefix + value;
      if (names.has(fullName)) {
        throw new Error(`Nom de route déjà utilisé : ${fullName}`);
      }
      names.set(fullName, route);
      route.name = fullName;
      return pending;
    },
    middleware: (...list) => {
      route.middlewares.push(...list);
      return pending;
    },
  };

  return pending;
};

export const Route = {
  get: (path: string, controller: Controller): PendingRoute => {
    return register('GET', path, controller);
  },
  post: (path: string, controller: Controller): PendingRoute => {
    return register('POST', path, controller);
  },
  put: (path: string, controller: Controller): PendingRoute => {
    return register('PUT', path, controller);
  },
  patch: (path: string, controller: Controller): PendingRoute => {
    return register('PATCH', path, controller);
  },
  delete: (path: string, controller: Controller): PendingRoute => {
    return register('DELETE', path, controller);
  },
  ws: (path: string, controller: Controller): PendingRoute => {
    return register('WS', path, controller);
  },
  group: (options: GroupOptions, callback: () => void): void => {
    groups.push({
      prefix: options.prefix ?? '',
      middlewares: options.middlewares ?? [],
      name: options.name ?? '',
      version: options.version ?? '',
    });
    callback();
    groups.pop();
  },
  setDefaultVersion: (version: string): void => {
    defaultVersion = version;
  },
  find: (method: string, path: string): RouteMatch => {
    return findRoute(root, method, path);
  },
  named: (name: string): RouteDefinition | undefined => {
    return names.get(name);
  },
  url: (name: string, params?: UrlParams, query?: UrlQuery): string => {
    const route = names.get(name);
    if (route === undefined) {
      throw new Error(`Route inconnue : ${name}`);
    }
    return buildUrl(route, name, params, query);
  },
  clear: (): void => {
    root = createRouteNode();
    names = new Map();
    groups = [];
    defaultVersion = 'v1';
  },
};
