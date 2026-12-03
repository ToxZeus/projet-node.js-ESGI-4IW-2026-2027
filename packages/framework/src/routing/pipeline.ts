import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Context } from '../http/context.ts';
import { createContext } from '../http/context.ts';
import { handleError } from '../http/error-handler.ts';
import { HttpError, toErrorBody } from '../http/errors.ts';
import type { HttpResponse } from '../http/response.ts';
import { json, sendResponse } from '../http/response.ts';
import type { Controller, Middleware, RouteMatch } from './router.ts';
import { Route } from './routes.ts';

const notFound = (): HttpResponse => {
  return json(toErrorBody(new HttpError(404, 'NOT_FOUND', 'Route introuvable')), 404);
};

const methodNotAllowed = (allowed: string[]): HttpResponse => {
  const error = new HttpError(405, 'METHOD_NOT_ALLOWED', 'Méthode non autorisée');
  return { status: 405, format: 'json', headers: { Allow: allowed.join(', ') }, body: toErrorBody(error) };
};

const findController = (match: RouteMatch): Controller => {
  if (match.route !== null) {
    return match.route.controller;
  }
  if (match.allowed.length > 0) {
    return () => methodNotAllowed(match.allowed);
  }
  return notFound;
};

const runChain = async (ctx: Context, middlewares: Middleware[], controller: Controller): Promise<void> => {
  const dispatch = async (index: number): Promise<void> => {
    if (index === middlewares.length) {
      const result = await controller(ctx);
      sendResponse(ctx.response, result);
      return;
    }
    await middlewares[index](ctx, () => dispatch(index + 1));
  };

  await dispatch(0);
};

export const handleRequest = async (
  request: IncomingMessage,
  response: ServerResponse,
  middlewares: Middleware[],
  production: boolean,
): Promise<void> => {
  try {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const match = Route.find(request.method ?? 'GET', url.pathname);

    const ctx = createContext(request, response, match.params);
    ctx.route = match.route;

    const chain: Middleware[] = [...middlewares];
    if (match.route !== null) {
      chain.push(...match.route.middlewares);
    }

    await runChain(ctx, chain, findController(match));
  } catch (error) {
    sendResponse(response, handleError(error, production));
  }
};
