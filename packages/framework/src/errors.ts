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
