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

export interface ArrayOptions {
  min?: number;
  max?: number;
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

export const optional = <T>(schema: Schema<T>): Schema<T | undefined> => {
  return {
    parse: (input, path) => {
      if (input === undefined) {
        return { ok: true, value: undefined };
      }
      return schema.parse(input, path);
    },
  };
};

export const defaultValue = <T>(schema: Schema<T>, fallback: T): Schema<T> => {
  return {
    parse: (input, path) => {
      if (input === undefined) {
        return { ok: true, value: fallback };
      }
      return schema.parse(input, path);
    },
  };
};

export const array = <T>(itemSchema: Schema<T>, options: ArrayOptions = {}): Schema<T[]> => {
  return {
    parse: (input, path) => {
      if (!Array.isArray(input)) {
        return fail(path, 'Doit être un tableau');
      }
      if (options.min !== undefined && input.length < options.min) {
        return fail(path, `Doit contenir au moins ${options.min} éléments`);
      }
      if (options.max !== undefined && input.length > options.max) {
        return fail(path, `Doit contenir au plus ${options.max} éléments`);
      }

      const result: T[] = [];
      const issues: ValidationIssue[] = [];

      for (let index = 0; index < input.length; index++) {
        const itemPath = path === '' ? `[${index}]` : `${path}[${index}]`;
        const parsed = itemSchema.parse(input[index], itemPath);
        if (parsed.ok) {
          result.push(parsed.value);
        } else {
          issues.push(...parsed.issues);
        }
      }

      if (issues.length > 0) {
        return { ok: false, issues };
      }
      return { ok: true, value: result };
    },
  };
};

type ObjectOutput<T extends Record<string, Schema<unknown>>> = {
  [K in keyof T]: Infer<T[K]>;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

export const object = <T extends Record<string, Schema<unknown>>>(shape: T): Schema<ObjectOutput<T>> => {
  const entries = Object.entries(shape);

  return {
    parse: (input, path) => {
      if (!isPlainObject(input)) {
        return fail(path, 'Doit être un objet');
      }

      const output: Record<string, unknown> = {};
      const issues: ValidationIssue[] = [];

      for (const [key, fieldSchema] of entries) {
        const fieldPath = path === '' ? key : `${path}.${key}`;
        const parsed = fieldSchema.parse(input[key], fieldPath);
        if (parsed.ok) {
          if (parsed.value !== undefined) {
            output[key] = parsed.value;
          }
        } else {
          issues.push(...parsed.issues);
        }
      }

      if (issues.length > 0) {
        return { ok: false, issues };
      }

      return { ok: true, value: output as ObjectOutput<T> };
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
