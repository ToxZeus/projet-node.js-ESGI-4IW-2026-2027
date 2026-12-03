import { describe, expect, it } from 'vitest';
import { HttpError, toErrorBody } from '../../src/http/errors.ts';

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
