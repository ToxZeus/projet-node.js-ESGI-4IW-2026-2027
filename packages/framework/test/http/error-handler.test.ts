import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleError } from '../../src/http/error-handler.ts';
import { HttpError } from '../../src/http/errors.ts';

describe('handleError', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('garde le statut et le format d’une HttpError', () => {
    const result = handleError(new HttpError(422, 'VALIDATION_ERROR', 'Données invalides', { email: 'obligatoire' }), true);

    expect(result.status).toBe(422);
    expect(result.body).toEqual({
      error: { code: 'VALIDATION_ERROR', message: 'Données invalides', details: { email: 'obligatoire' } },
    });
  });

  it('cache le message d’une erreur interne en production', () => {
    const result = handleError(new Error('connexion à la base refusée'), true);

    expect(result.status).toBe(500);
    expect(result.body).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Erreur interne', details: null },
    });
  });

  it('montre le message d’une erreur interne hors production', () => {
    const result = handleError(new Error('connexion à la base refusée'), false);

    expect(result.status).toBe(500);
    expect(result.body).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'connexion à la base refusée', details: null },
    });
  });

  it('accepte une valeur levée qui n’est pas une Error', () => {
    const result = handleError('panne', false);

    expect(result.body).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'panne', details: null },
    });
  });

  it('affiche l’erreur interne dans la console', () => {
    const error = new Error('panne');

    handleError(error, true);

    expect(console.error).toHaveBeenCalledWith(error);
  });

  it('n’affiche pas une HttpError dans la console', () => {
    handleError(new HttpError(404, 'NOT_FOUND', 'Route introuvable'), true);

    expect(console.error).not.toHaveBeenCalled();
  });
});
