import { describe, expect, it } from 'vitest';
import type { ParamSegment } from '../../src/routing/pattern.ts';
import { compilePattern, matchParam, splitPath } from '../../src/routing/pattern.ts';

const compileParam = (pattern: string): ParamSegment => {
  const segment = compilePattern(pattern)[0];
  if (segment.type !== 'param') {
    throw new Error('Le premier segment devrait être un paramètre');
  }
  return segment;
};

describe('compilePattern', () => {
  it('compile la racine', () => {
    expect(compilePattern('/')).toEqual([]);
  });

  it('compile des littéraux', () => {
    expect(compilePattern('/api/tasks')).toEqual([
      { type: 'static', value: 'api' },
      { type: 'static', value: 'tasks' },
    ]);
  });

  it('compile un paramètre seul sur un segment', () => {
    const segments = compilePattern('/users/{userId}');

    expect(segments).toEqual([
      { type: 'static', value: 'users' },
      { type: 'param', name: 'userId', suffix: '' },
    ]);
  });

  it('compile plusieurs paramètres sur des segments différents', () => {
    const segments = compilePattern('/users/{userId}/articles/{articleId}');

    expect(segments[1]).toEqual({ type: 'param', name: 'userId', suffix: '' });
    expect(segments[3]).toEqual({ type: 'param', name: 'articleId', suffix: '' });
  });

  it('compile un paramètre avec une extension fixe', () => {
    expect(compilePattern('/exports/{nom}.json')[1]).toEqual({ type: 'param', name: 'nom', suffix: '.json' });
  });

  it('compile une fin de chemin entière', () => {
    expect(compilePattern('/files/{chemin*}')).toEqual([
      { type: 'static', value: 'files' },
      { type: 'rest', name: 'chemin' },
    ]);
  });

  it('refuse un motif qui ne commence pas par /', () => {
    expect(() => compilePattern('api/tasks')).toThrow('Motif de route invalide : api/tasks');
  });

  it('refuse un segment vide', () => {
    expect(() => compilePattern('/api//tasks')).toThrow('Motif de route invalide');
    expect(() => compilePattern('/api/tasks/')).toThrow('Motif de route invalide');
  });

  it('refuse des accolades mal écrites', () => {
    expect(() => compilePattern('/users/{}')).toThrow('Motif de route invalide');
    expect(() => compilePattern('/users/{id')).toThrow('Motif de route invalide');
    expect(() => compilePattern('/users/id}')).toThrow('Motif de route invalide');
    expect(() => compilePattern('/users/a{id}')).toThrow('Motif de route invalide');
    expect(() => compilePattern('/users/{a}{b}')).toThrow('Motif de route invalide');
  });

  it('refuse une fin de chemin qui n’est pas à la fin', () => {
    expect(() => compilePattern('/files/{chemin*}/info')).toThrow('doit être à la fin');
  });

  it('refuse un paramètre en double', () => {
    expect(() => compilePattern('/users/{id}/friends/{id}')).toThrow('Paramètre « id » en double');
  });
});

describe('matchParam', () => {
  it('lit la valeur d’un paramètre', () => {
    expect(matchParam(compileParam('/{userId}'), '42')).toBe('42');
  });

  it('refuse une valeur vide', () => {
    expect(matchParam(compileParam('/{userId}'), '')).toBeNull();
  });

  it('gère une extension fixe', () => {
    const segment = compileParam('/{nom}.json');

    expect(matchParam(segment, 'rapport.json')).toBe('rapport');
    expect(matchParam(segment, 'rapport.xml')).toBeNull();
    expect(matchParam(segment, '.json')).toBeNull();
    expect(matchParam(segment, 'json')).toBeNull();
  });
});

describe('splitPath', () => {
  it('découpe la racine', () => {
    expect(splitPath('/')).toEqual([]);
  });

  it('découpe un chemin en segments', () => {
    expect(splitPath('/api/tasks/42')).toEqual(['api', 'tasks', '42']);
  });

  it('garde les segments vides', () => {
    expect(splitPath('/api/tasks//')).toEqual(['api', 'tasks', '', '']);
  });

  it('décode chaque segment', () => {
    expect(splitPath('/recherche/caf%C3%A9%20cr%C3%A8me')).toEqual(['recherche', 'café crème']);
  });

  it('garde un / encodé dans un seul segment', () => {
    expect(splitPath('/files/a%2Fb')).toEqual(['files', 'a/b']);
  });

  it('refuse un encodage invalide', () => {
    expect(splitPath('/files/%E0')).toBeNull();
  });
});
