export class HttpError extends Error {
  status: number;
  code: string;
  details: unknown;

  constructor(status: number, code: string, message: string, details: unknown = null) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface ErrorBody {
  error: {
    code: string;
    message: string;
    details: unknown;
  };
}

export const toErrorBody = (error: HttpError): ErrorBody => {
  return {
    error: {
      code: error.code,
      message: error.message,
      details: error.details,
    },
  };
};

// Message lisible d'une erreur quelconque, pour un journal ou un terminal. Une AggregateError (par exemple
// une base injoignable, pg essayant chaque adresse de l'hôte) a un message vide : on donne celui de chaque cause.
export const describeError = (error: unknown): string => {
  if (error instanceof AggregateError && error.errors.length > 0) {
    return error.errors.map(describeError).join(' ; ');
  }
  if (error instanceof Error) {
    return error.message !== '' ? error.message : error.name;
  }
  return String(error);
};
