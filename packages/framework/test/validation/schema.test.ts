import { describe, expect, it } from 'vitest';
import { HttpError } from '../../src/http/errors.ts';
import type { Infer } from '../../src/validation/schema.ts';
import {
  array,
  boolean,
  defaultValue,
  enumOf,
  integer,
  number,
  object,
  optional,
  string,
  validate,
} from '../../src/validation/schema.ts';

describe('Validation — types primitifs (1.18)', () => {
  it('valide les chaînes avec min, max et pattern', () => {
    const schema = string({ min: 3, max: 10, pattern: /^[a-z]+$/ });

    expect(validate(schema, 'bonjour')).toBe('bonjour');
    expect(() => validate(schema, 123)).toThrow(HttpError);
    expect(() => validate(schema, 'ab')).toThrow(HttpError);
    expect(() => validate(schema, 'abcdefghijk')).toThrow(HttpError);
    expect(() => validate(schema, 'BonJour')).toThrow(HttpError);
  });

  it('valide les nombres et entiers avec bornes et signe', () => {
    const numSchema = number({ min: -5, max: 10 });
    const posInt = integer({ positive: true });
    const negNum = number({ negative: true });

    expect(validate(numSchema, 3.5)).toBe(3.5);
    expect(validate(posInt, 4)).toBe(4);
    expect(validate(negNum, -0.5)).toBe(-0.5);

    expect(() => validate(numSchema, '3')).toThrow(HttpError);
    expect(() => validate(numSchema, Number.NaN)).toThrow(HttpError);
    expect(() => validate(numSchema, -6)).toThrow(HttpError);
    expect(() => validate(numSchema, 11)).toThrow(HttpError);
    expect(() => validate(posInt, 1.5)).toThrow(HttpError);
    expect(() => validate(posInt, 0)).toThrow(HttpError);
    expect(() => validate(negNum, 0)).toThrow(HttpError);
  });

  it('valide les booléens et les énumérations', () => {
    const boolSchema = boolean();
    const roleSchema = enumOf(['user', 'admin']);

    expect(validate(boolSchema, true)).toBe(true);
    expect(validate(roleSchema, 'admin')).toBe('admin');

    expect(() => validate(boolSchema, 'true')).toThrow(HttpError);
    expect(() => validate(roleSchema, 'superadmin')).toThrow(HttpError);
    expect(() => validate(roleSchema, 1)).toThrow(HttpError);
  });
});

describe('Validation — structures composées, nettoyage et 422 (1.19)', () => {
  it('valide les tableaux avec bornes et éléments imbriqués', () => {
    const schema = array(integer({ min: 1 }), { min: 1, max: 3 });

    expect(validate(schema, [1, 2])).toEqual([1, 2]);
    expect(() => validate(schema, 'pas-un-tableau')).toThrow(HttpError);
    expect(() => validate(schema, [])).toThrow(HttpError);
    expect(() => validate(schema, [1, 2, 3, 4])).toThrow(HttpError);

    try {
      validate(schema, [1, -2, 'x']);
    } catch (error) {
      expect(error).toBeInstanceOf(HttpError);
      const httpError = error as HttpError;
      expect(httpError.status).toBe(422);
      expect(httpError.details).toEqual([
        { path: '[1]', message: 'Doit être supérieur ou égal à 1' },
        { path: '[2]', message: 'Doit être un entier' },
      ]);
    }
  });

  it('valide un objet imbriqué, applique les défauts et supprime les clés non déclarées', () => {
    const userSchema = object({
      email: string({ min: 3 }),
      bio: optional(string()),
      visibility: defaultValue(enumOf(['public', 'private']), 'private'),
      profile: object({
        displayName: string(),
      }),
      tags: array(string()),
    });

    type UserInput = Infer<typeof userSchema>;

    const result: UserInput = validate(userSchema, {
      email: 'alice@test.fr',
      role: 'admin',
      id: 999,
      profile: {
        displayName: 'Alice',
        extraNested: true,
      },
      tags: ['voyage'],
    });

    expect(result).toEqual({
      email: 'alice@test.fr',
      visibility: 'private',
      profile: { displayName: 'Alice' },
      tags: ['voyage'],
    });
    expect('role' in result).toBe(false);
    expect('id' in result).toBe(false);
  });

  it('retourne toutes les erreurs champ par champ dans une 422', () => {
    const schema = object({
      title: string({ min: 2 }),
      nested: object({
        count: integer({ positive: true }),
      }),
      items: array(object({ name: string({ min: 1 }) })),
    });

    expect(() => validate(schema, null)).toThrow(HttpError);
    expect(() => validate(schema, [])).toThrow(HttpError);

    try {
      validate(schema, {
        title: 'a',
        nested: { count: 0 },
        items: [{ name: '' }],
      });
    } catch (error) {
      expect(error).toBeInstanceOf(HttpError);
      const httpError = error as HttpError;
      expect(httpError.status).toBe(422);
      expect(httpError.code).toBe('VALIDATION_ERROR');
      expect(httpError.details).toEqual([
        { path: 'title', message: 'Doit contenir au moins 2 caractères' },
        { path: 'nested.count', message: 'Doit être strictement positif' },
        { path: 'items[0].name', message: 'Doit contenir au moins 1 caractères' },
      ]);
    }
  });

  it('valide optional et defaultValue lorsque une valeur est fournie', () => {
    const schema = object({
      opt: optional(string({ min: 2 })),
      def: defaultValue(integer({ min: 1 }), 10),
    });

    expect(validate(schema, { opt: 'ok', def: 5 })).toEqual({ opt: 'ok', def: 5 });
  });
});
