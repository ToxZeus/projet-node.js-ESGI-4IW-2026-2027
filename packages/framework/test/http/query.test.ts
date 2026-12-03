import { describe, expect, it } from 'vitest';
import { parseQuery } from '../../src/http/query.ts';

describe('parseQuery', () => {
  it('renvoie un objet vide sans paramètres', () => {
    expect(parseQuery('/articles')).toEqual({});
  });

  it('lit les paramètres', () => {
    expect(parseQuery('/articles?page=2&tri=date')).toEqual({ page: '2', tri: 'date' });
  });

  it('garde les valeurs en texte', () => {
    expect(parseQuery('/articles?page=2').page).toBe('2');
  });

  it('décode les caractères encodés', () => {
    expect(parseQuery('/recherche?q=caf%C3%A9%20cr%C3%A8me&nom=jean+dupont')).toEqual({
      q: 'café crème',
      nom: 'jean dupont',
    });
  });

  it('met une chaîne vide pour un paramètre sans valeur', () => {
    expect(parseQuery('/articles?brouillon')).toEqual({ brouillon: '' });
  });

  it('garde la dernière valeur si un paramètre est répété', () => {
    expect(parseQuery('/articles?page=1&page=3')).toEqual({ page: '3' });
  });

  it('ne prend pas le fragment', () => {
    expect(parseQuery('/articles?page=2#haut')).toEqual({ page: '2' });
  });
});
