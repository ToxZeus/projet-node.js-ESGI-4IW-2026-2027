import { describe, expect, it } from 'vitest';
import { HttpError } from '../../src/http/errors.ts';
import type { Infer } from '../../src/validation/schema.ts';
import { boolean, enumOf, integer, number, string, validate } from '../../src/validation/schema.ts';

describe('Validation — types primitifs (1.18)', () => {
  it('valide les chaînes avec min, max et pattern', () => {
    const schema = string({ min: 3, max: 10, pattern: /^[a-z]+$/ });
    const value: Infer<typeof schema> = validate(schema, 'bonjour');

    expect(value).toBe('bonjour');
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
