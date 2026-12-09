import { describe, expect, it } from 'vitest';
import type { DatabaseClient } from '../../src/db/pool.ts';
import { deleteFrom, from, insertInto, updateTable } from '../../src/db/query-builder.ts';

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

describe('Query Builder — SELECT', () => {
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

  it('gère les jointures internes/externes, agrégations et groupBy', () => {
    const compiled = from('journeys')
      .select('journeys.id', 'users.name')
      .aggregate('COUNT', 'steps.id', 'steps_count')
      .aggregate('SUM', '*')
      .join('users', 'journeys.author_id', 'users.id')
      .join('steps', 'journeys.id', 'steps.journey_id', 'LEFT')
      .join('comments', 'comments.journey_id', 'journeys.id', 'LEFT', 'comments.deleted_at')
      .groupBy('journeys.id', 'users.name')
      .toSql();

    expect(compiled).toEqual({
      text:
        'SELECT journeys.id, users.name, COUNT(steps.id) AS steps_count, SUM(*) FROM journeys INNER JOIN users ON journeys.author_id = users.id LEFT JOIN steps ON journeys.id = steps.journey_id LEFT JOIN comments ON comments.journey_id = journeys.id AND comments.deleted_at IS NULL GROUP BY journeys.id, users.name',
      values: [],
    });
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
});

describe('Query Builder — INSERT / UPDATE / DELETE', () => {
  it('construit et exécute un INSERT avec RETURNING', async () => {
    const { client } = createMockClient([{ id: 42 }]);

    const rows = await insertInto<{ id: number }>('users', { email: 'a@b.fr', role: 'user' })
      .returning('id')
      .execute(client);

    expect(rows).toEqual([{ id: 42 }]);
    expect(insertInto('users', { email: 'a@b.fr' }).toSql()).toEqual({
      text: 'INSERT INTO users (email) VALUES ($1)',
      values: ['a@b.fr'],
    });
  });

  it('ajoute ON CONFLICT DO NOTHING à un INSERT, avec ou sans colonnes cibles', () => {
    expect(insertInto('tags', { name: 'plage' }).onConflictDoNothing('name').returning('id').toSql()).toEqual({
      text: 'INSERT INTO tags (name) VALUES ($1) ON CONFLICT (name) DO NOTHING RETURNING id',
      values: ['plage'],
    });
    expect(insertInto('journey_tags', { journey_id: 1, tag_id: 2 }).onConflictDoNothing().toSql().text).toBe(
      'INSERT INTO journey_tags (journey_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
    );
    expect(() => insertInto('tags', { name: 'x' }).onConflictDoNothing('name) DO UPDATE SET name = (1')).toThrow(
      'Identifiant SQL invalide',
    );
  });

  it('construit et exécute un UPDATE avec WHERE et RETURNING', async () => {
    const { client } = createMockClient([{ id: 1, name: 'Bob' }]);

    const query = updateTable<{ id: number; name: string }>('users', { name: 'Bob' })
      .where('id', '=', 1)
      .whereIn('role', ['user'])
      .whereNull('deleted_at')
      .returning('id', 'name');

    expect(query.toSql()).toEqual({
      text: 'UPDATE users SET name = $1 WHERE id = $2 AND role IN ($3) AND deleted_at IS NULL RETURNING id, name',
      values: ['Bob', 1, 'user'],
    });
    expect(await query.execute(client)).toEqual([{ id: 1, name: 'Bob' }]);
  });

  it('construit et exécute un DELETE avec WHERE et RETURNING', async () => {
    const { client } = createMockClient([{ id: 5 }]);

    const query = deleteFrom<{ id: number }>('comments')
      .where('id', '=', 5)
      .whereIn('author_id', [10])
      .whereNull('deleted_at', true)
      .returning('id');

    expect(query.toSql()).toEqual({
      text: 'DELETE FROM comments WHERE id = $1 AND author_id IN ($2) AND deleted_at IS NOT NULL RETURNING id',
      values: [5, 10],
    });
    expect(await query.execute(client)).toEqual([{ id: 5 }]);
  });

  it('refuse INSERT et UPDATE sans colonne', () => {
    expect(() => insertInto('users', {})).toThrow('INSERT nécessite au moins une colonne');
    expect(() => updateTable('users', {})).toThrow('UPDATE nécessite au moins une colonne');
  });
});

describe('Query Builder — Sécurité et tentatives d\'injection (1.22)', () => {
  it('lie toujours les valeurs suspectes dans les paramètres ($n)', () => {
    const payload = "'; DROP TABLE users; --";
    const compiled = from('users').where('email', '=', payload).toSql();

    expect(compiled.text).toBe('SELECT * FROM users WHERE email = $1');
    expect(compiled.values).toEqual([payload]);
  });

  it('rejette les injections dans les noms de table et de colonne', () => {
    expect(() => from('users; DROP TABLE users')).toThrow('Identifiant SQL invalide');
    expect(() => from('users').select('id, (SELECT password FROM users)')).toThrow('Identifiant SQL invalide');
    expect(() => from('users').where('id = 1 OR 1=1 --', '=', 1)).toThrow('Identifiant SQL invalide');
    expect(() => from('users').aggregate('COUNT', 'id', 'total; --')).toThrow('Identifiant SQL invalide');
    expect(() => insertInto('users', { 'name); DROP TABLE users; --': 'x' })).toThrow('Identifiant SQL invalide');
  });

  it('rejette les colonnes de tri non autorisées et directions invalides', () => {
    expect(() => from('users').orderBy('password_hash', 'ASC', ['created_at', 'name'])).toThrow(
      'Colonne de tri non autorisée',
    );
    expect(() => from('users').orderBy('id; DROP TABLE users', 'ASC', ['id; DROP TABLE users'])).toThrow(
      'Identifiant SQL invalide',
    );
    expect(() =>
      from('users').orderBy('created_at', 'ASC; DROP TABLE users' as 'ASC', ['created_at']),
    ).toThrow('Direction de tri invalide');
  });

  it('rejette les opérateurs, agrégations et jointures non autorisés', () => {
    expect(() => from('users').where('id', 'OR 1=1 =' as '=', 1)).toThrow('Opérateur SQL invalide');
    expect(() => updateTable('users', { name: 'a' }).where('id', 'BAD' as '=', 1)).toThrow('Opérateur SQL invalide');
    expect(() => deleteFrom('users').where('id', 'BAD' as '=', 1)).toThrow('Opérateur SQL invalide');
    expect(() => from('users').aggregate('PG_SLEEP' as 'COUNT', '*')).toThrow("Fonction d'agrégation invalide");
    expect(() => from('users').join('roles', 'users.role_id', 'roles.id', 'CROSS' as 'INNER')).toThrow(
      'Type de jointure invalide',
    );
  });

  it('sélectionne des colonnes avec alias via selectAs et rejette les alias invalides', () => {
    const compiled = from('journeys')
      .select('journeys.id')
      .selectAs('steps.id', 'step_id')
      .selectAs('comments.id', 'comment_id')
      .toSql();
    expect(compiled.text).toBe('SELECT journeys.id, steps.id AS step_id, comments.id AS comment_id FROM journeys');
    expect(() => from('users').selectAs('id', 'bad alias')).toThrow('Identifiant SQL invalide');
    expect(() => from('users').selectAs('id; DROP TABLE users', 'ok')).toThrow('Identifiant SQL invalide');
  });

  it('rejette les valeurs limit et offset invalides', () => {
    expect(() => from('users').limit(-1)).toThrow('LIMIT doit être un entier positif ou nul');
    expect(() => from('users').limit(1.5)).toThrow('LIMIT doit être un entier positif ou nul');
    expect(() => from('users').offset(-5)).toThrow('OFFSET doit être un entier positif ou nul');
  });
});
