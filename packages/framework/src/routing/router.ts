import type { Context } from '../http/context.ts';
import type { ParamSegment, RestSegment } from './pattern.ts';
import { compilePattern, matchParam, splitPath } from './pattern.ts';
import type { HttpResponse } from '../http/response.ts';

export type Controller = (ctx: Context) => HttpResponse | Promise<HttpResponse>;

export type Next = () => Promise<void>;

export type Middleware = (ctx: Context, next: Next) => Promise<void>;

export interface RouteDefinition {
  method: string;
  path: string;
  version: string;
  controller: Controller;
  name: string | null;
  middlewares: Middleware[];
}

interface ParamChild {
  key: string;
  segment: ParamSegment;
  node: RouteNode;
}

interface RestChild {
  segment: RestSegment;
  node: RouteNode;
}

export interface RouteNode {
  statics: Map<string, RouteNode>;
  params: ParamChild[];
  rest: RestChild | null;
  routes: Map<string, RouteDefinition>;
}

export interface RouteMatch {
  route: RouteDefinition | null;
  params: Record<string, string>;
  allowed: string[];
}

export const createRouteNode = (): RouteNode => {
  return { statics: new Map(), params: [], rest: null, routes: new Map() };
};

const findParamChild = (node: RouteNode, key: string): ParamChild | undefined => {
  for (const child of node.params) {
    if (child.key === key) {
      return child;
    }
  }
  return undefined;
};

export const addRoute = (root: RouteNode, route: RouteDefinition): void => {
  let node = root;

  for (const segment of compilePattern(route.path)) {
    if (segment.type === 'static') {
      let child = node.statics.get(segment.value);
      if (child === undefined) {
        child = createRouteNode();
        node.statics.set(segment.value, child);
      }
      node = child;
    } else if (segment.type === 'param') {
      const key = `${segment.name}:${segment.suffix}`;
      let child = findParamChild(node, key);
      if (child === undefined) {
        child = { key, segment, node: createRouteNode() };
        node.params.push(child);
      }
      node = child.node;
    } else {
      if (node.rest === null) {
        node.rest = { segment, node: createRouteNode() };
      }
      node = node.rest.node;
    }
  }

  node.routes.set(route.method, route);
};

const findNode = (node: RouteNode, parts: string[], index: number, params: Record<string, string>): RouteNode | null => {
  if (index === parts.length) {
    if (node.routes.size > 0) {
      return node;
    }
    return null;
  }

  const part = parts[index];

  const staticChild = node.statics.get(part);
  if (staticChild !== undefined) {
    const found = findNode(staticChild, parts, index + 1, params);
    if (found !== null) {
      return found;
    }
  }

  for (const child of node.params) {
    const value = matchParam(child.segment, part);
    if (value !== null) {
      const found = findNode(child.node, parts, index + 1, params);
      if (found !== null) {
        params[child.segment.name] = value;
        return found;
      }
    }
  }

  if (node.rest !== null && node.rest.node.routes.size > 0) {
    const restParts = parts.slice(index);
    if (!restParts.includes('')) {
      params[node.rest.segment.name] = restParts.join('/');
      return node.rest.node;
    }
  }

  return null;
};

export const findRoute = (root: RouteNode, method: string, path: string): RouteMatch => {
  const parts = splitPath(path);
  if (parts === null) {
    return { route: null, params: {}, allowed: [] };
  }

  const params: Record<string, string> = {};
  const node = findNode(root, parts, 0, params);
  if (node === null) {
    return { route: null, params: {}, allowed: [] };
  }

  const route = node.routes.get(method);
  if (route === undefined) {
    return { route: null, params: {}, allowed: [...node.routes.keys()] };
  }

  return { route, params, allowed: [] };
};
