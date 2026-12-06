import { HttpError } from '../http/errors.ts';

export interface ValidationIssue {
  path: string;
  message: string;
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; issues: ValidationIssue[] };

export interface Schema<T> {
  parse: (input: unknown, path: string) => ValidationResult<T>;
}

export type Infer<S> = S extends Schema<infer T> ? T : never;

export interface StringOptions {
  min?: number;
  max?: number;
  pattern?: RegExp;
}

export interface NumberOptions {
  min?: number;
  max?: number;
  positive?: boolean;
  negative?: boolean;
}

const fail = (path: string, message: string): ValidationResult<never> => {
  return { ok: false, issues: [{ path, message }] };
};

export const string = (options: StringOptions = {}): Schema<string> => {
  return {
    parse: (input, path) => {
      if (typeof input !== 'string') {
        return fail(path, 'Doit être une chaîne de caractères');
      }
      if (options.min !== undefined && input.length < options.min) {
        return fail(path, `Doit contenir au moins ${options.min} caractères`);
      }
      if (options.max !== undefined && input.length > options.max) {
        return fail(path, `Doit contenir au plus ${options.max} caractères`);
      }
      if (options.pattern !== undefined && !options.pattern.test(input)) {
        return fail(path, 'Format invalide');
      }
      return { ok: true, value: input };
    },
  };
};

const checkNumberBounds = (value: number, options: NumberOptions, path: string): ValidationIssue | null => {
  if (options.min !== undefined && value < options.min) {
    return { path, message: `Doit être supérieur ou égal à ${options.min}` };
  }
  if (options.max !== undefined && value > options.max) {
    return { path, message: `Doit être inférieur ou égal à ${options.max}` };
  }
  if (options.positive && value <= 0) {
    return { path, message: 'Doit être strictement positif' };
  }
  if (options.negative && value >= 0) {
    return { path, message: 'Doit être strictement négatif' };
  }
  return null;
};

export const number = (options: NumberOptions = {}): Schema<number> => {
  return {
    parse: (input, path) => {
      if (typeof input !== 'number' || !Number.isFinite(input)) {
        return fail(path, 'Doit être un nombre');
      }
      const boundIssue = checkNumberBounds(input, options, path);
      if (boundIssue !== null) {
        return { ok: false, issues: [boundIssue] };
      }
      return { ok: true, value: input };
    },
  };
};

export const integer = (options: NumberOptions = {}): Schema<number> => {
  return {
    parse: (input, path) => {
      if (typeof input !== 'number' || !Number.isInteger(input)) {
        return fail(path, 'Doit être un entier');
      }
      const boundIssue = checkNumberBounds(input, options, path);
      if (boundIssue !== null) {
        return { ok: false, issues: [boundIssue] };
      }
      return { ok: true, value: input };
    },
  };
};

export const boolean = (): Schema<boolean> => {
  return {
    parse: (input, path) => {
      if (typeof input !== 'boolean') {
        return fail(path, 'Doit être un booléen');
      }
      return { ok: true, value: input };
    },
  };
};

export const enumOf = <const T extends readonly [string, ...string[]]>(values: T): Schema<T[number]> => {
  const allowed = new Set<string>(values);
  return {
    parse: (input, path) => {
      if (typeof input !== 'string' || !allowed.has(input)) {
        return fail(path, `Doit être l'une des valeurs : ${values.join(', ')}`);
      }
      return { ok: true, value: input as T[number] };
    },
  };
};

export const validate = <T>(schema: Schema<T>, input: unknown): T => {
  const result = schema.parse(input, '');
  if (!result.ok) {
    throw new HttpError(422, 'VALIDATION_ERROR', 'Données invalides', result.issues);
  }
  return result.value;
};
