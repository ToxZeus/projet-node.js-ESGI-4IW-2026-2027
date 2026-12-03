import { HttpError, toErrorBody } from './errors.ts';
import type { HttpResponse } from './response.ts';
import { json } from './response.ts';

export const handleError = (error: unknown, production: boolean): HttpResponse => {
  if (error instanceof HttpError) {
    return json(toErrorBody(error), error.status);
  }

  console.error(error);

  let message = 'Erreur interne';
  if (!production) {
    message = error instanceof Error ? error.message : String(error);
  }

  return json(toErrorBody(new HttpError(500, 'INTERNAL_ERROR', message)), 500);
};
