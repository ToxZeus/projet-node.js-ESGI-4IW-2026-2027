import { describe, expect, it } from 'vitest';
import { describeError, HttpError, toErrorBody } from '../../src/http/errors.ts';

describe('HttpError', () => {
  it('garde le statut, le code et le message', () => {
    const error = new HttpError(404, 'NOT_FOUND', 'Route introuvable');

    expect(error.status).toBe(404);
    expect(error.code).toBe('NOT_FOUND');
    expect(error.message).toBe('Route introuvable');
  });

  it('a des détails à null par défaut', () => {
    const error = new HttpError(404, 'NOT_FOUND', 'Route introuvable');

    expect(error.details).toBeNull();
  });

  it('garde les détails fournis', () => {
    const error = new HttpError(422, 'VALIDATION_ERROR', 'Données invalides', { email: 'obligatoire' });

    expect(error.details).toEqual({ email: 'obligatoire' });
  });

  it('est une vraie erreur', () => {
    const error = new HttpError(500, 'INTERNAL_ERROR', 'Erreur interne');

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(HttpError);
    expect(error.name).toBe('HttpError');
  });
});

describe('toErrorBody', () => {
  it('produit le format d’erreur unique', () => {
    const error = new HttpError(422, 'VALIDATION_ERROR', 'Données invalides', { email: 'obligatoire' });

    expect(toErrorBody(error)).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Données invalides',
        details: { email: 'obligatoire' },
      },
    });
  });

  it('met details à null quand il n’y en a pas', () => {
    const error = new HttpError(404, 'NOT_FOUND', 'Route introuvable');

    expect(toErrorBody(error)).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Route introuvable',
        details: null,
      },
    });
  });
});

describe('describeError', () => {
  it('renvoie le message d’une erreur', () => {
    expect(describeError(new Error('Port déjà utilisé'))).toBe('Port déjà utilisé');
  });

  it('renvoie le nom d’une erreur sans message', () => {
    expect(describeError(new TypeError())).toBe('TypeError');
  });

  it('détaille chaque cause d’une AggregateError, y compris imbriquée', () => {
    const error = new AggregateError(
      [new Error('connect ECONNREFUSED ::1:5432'), new AggregateError([new Error('connect ECONNREFUSED 127.0.0.1:5432')])],
      '',
    );

    expect(describeError(error)).toBe('connect ECONNREFUSED ::1:5432 ; connect ECONNREFUSED 127.0.0.1:5432');
  });

  it('garde le message d’une AggregateError sans cause', () => {
    expect(describeError(new AggregateError([], 'Aucune adresse'))).toBe('Aucune adresse');
  });

  it('convertit en texte une valeur qui n’est pas une erreur', () => {
    expect(describeError('échec')).toBe('échec');
    expect(describeError(42)).toBe('42');
  });
});
