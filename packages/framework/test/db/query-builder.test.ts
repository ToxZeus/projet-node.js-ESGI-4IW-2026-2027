import { describe, expect, it } from 'vitest';
import type { DatabaseClient } from '../../src/db/pool.ts';
import { from } from '../../src/db/query-builder.ts';

const createMockClient = (rows: Record<string, unknown>[] = []): { client: DatabaseClient; calls: { sql: string; params: unknown[] }[] } => {
  const calls: { sql: string; params: unknown[] }[] = [];
  const client: DatabaseClient = {
    query: async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return { rows: rows as T[], rowCount: rows.length };
    },
  };
  return { client, calls };
};

describe('Query Builder — SELECT (1.20)', () => {
  it('construit un SELECT simple avec * par défaut', () => {
    const compiled = from('users').toSql();
    expect(compiled).toEqual({ text: 'SELECT * FROM users', values: [] });
  });

  it('gère select, where, whereIn, whereNull, orderBy, limit et offset', () => {
    const compiled = from('journeys')
      .select('id', 'title')
      .where('visibility', '=', 'public')
      .whereIn('author_id', [1, 2])
      .whereNull('deleted_at')
      .whereNull('published_at', true)
      .orderBy('created_at', 'DESC', ['created_at', 'title'])
      .limit(10)
      .offset(20)
      .toSql();

    expect(compiled).toEqual({
      text:
        'SELECT id, title FROM journeys WHERE visibility = $1 AND author_id IN ($2, $3) AND deleted_at IS NULL AND published_at IS NOT NULL ORDER BY created_at DESC LIMIT $4 OFFSET $5',
      values: ['public', 1, 2, 10, 20],
    });
  });

  it('gère whereIn avec un tableau vide sans casser le SQL', () => {
    const compiled = from('users').whereIn('id', []).toSql();
    expect(compiled).toEqual({ text: 'SELECT * FROM users WHERE 1 = 0', values: [] });
  });

  it('exécute la requête et retourne execute() / first()', async () => {
    const { client, calls } = createMockClient([{ id: 1, name: 'Alice' }]);

    const rows = await from<{ id: number; name: string }>('users').select('id', 'name').execute(client);
    const first = await from<{ id: number; name: string }>('users').select('id', 'name').first(client);

    expect(rows).toEqual([{ id: 1, name: 'Alice' }]);
    expect(first).toEqual({ id: 1, name: 'Alice' });
    expect(calls).toHaveLength(2);
  });

  it('retourne null avec first() si aucun résultat', async () => {
    const { client } = createMockClient([]);
    const first = await from('users').first(client);
    expect(first).toBeNull();
  });

  it('valide les identifiants, opérateurs, colonnes de tri et bornes', () => {
    expect(() => from('users; DROP TABLE users')).toThrow('Identifiant SQL invalide');
    expect(() => from('users').select('id, (SELECT 1)')).toThrow('Identifiant SQL invalide');
    expect(() => from('users').where('id', 'BAD' as '=', 1)).toThrow('Opérateur SQL invalide');
    expect(() => from('users').orderBy('password', 'ASC', ['created_at'])).toThrow('Colonne de tri non autorisée');
    expect(() => from('users').orderBy('id; --', 'ASC', ['id; --'])).toThrow('Identifiant SQL invalide');
    expect(() => from('users').orderBy('created_at', 'BAD' as 'ASC', ['created_at'])).toThrow('Direction de tri invalide');
    expect(() => from('users').limit(-1)).toThrow('LIMIT doit être un entier positif ou nul');
    expect(() => from('users').offset(-1)).toThrow('OFFSET doit être un entier positif ou nul');
  });
});
