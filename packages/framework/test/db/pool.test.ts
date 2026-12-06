import { describe, expect, it, vi } from 'vitest';

const mockQuery = vi.fn();
const mockRelease = vi.fn();
const mockClientQuery = vi.fn();
const mockConnect = vi.fn(async () => ({
  query: mockClientQuery,
  release: mockRelease,
}));
const mockEnd = vi.fn(async () => {});

vi.mock('pg', () => {
  return {
    Pool: class {
      query = mockQuery;
      connect = mockConnect;
      end = mockEnd;
    },
  };
});

import { createPool } from '../../src/db/pool.ts';

describe('createPool', () => {
  it('exécute une requête paramétrée sur le pool', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 1 }], rowCount: 1 });
    const pool = createPool('postgres://user:pass@localhost:5432/db');

    const result = await pool.query<{ id: number }>('SELECT id FROM users WHERE id = $1', [1]);

    expect(mockQuery).toHaveBeenCalledWith('SELECT id FROM users WHERE id = $1', [1]);
    expect(result).toEqual({ rows: [{ id: 1 }], rowCount: 1 });
  });

  it('utilise un tableau vide par défaut pour les paramètres', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const pool = createPool('postgres://user:pass@localhost:5432/db');

    const result = await pool.query('SELECT 1');

    expect(mockQuery).toHaveBeenCalledWith('SELECT 1', []);
    expect(result).toEqual({ rows: [], rowCount: 0 });
  });

  it('valide une transaction réussie avec BEGIN et COMMIT', async () => {
    mockClientQuery.mockResolvedValue({ rows: [{ ok: true }], rowCount: 1 });
    mockRelease.mockClear();
    mockClientQuery.mockClear();

    const pool = createPool('postgres://user:pass@localhost:5432/db');
    const out = await pool.transaction(async (tx) => {
      const res = await tx.query<{ ok: boolean }>('SELECT true AS ok');
      const resDefault = await tx.query('SELECT 1', [42]);
      expect(resDefault.rowCount).toBe(1);
      return res.rows[0].ok;
    });

    expect(out).toBe(true);
    expect(mockClientQuery.mock.calls.map((c) => c[0])).toEqual([
      'BEGIN',
      'SELECT true AS ok',
      'SELECT 1',
      'COMMIT',
    ]);
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });

  it('annule une transaction avec ROLLBACK en cas d\'erreur', async () => {
    mockClientQuery.mockResolvedValue({ rows: [], rowCount: 0 });
    mockRelease.mockClear();
    mockClientQuery.mockClear();

    const pool = createPool('postgres://user:pass@localhost:5432/db');
    await expect(
      pool.transaction(async () => {
        throw new Error('échec métier');
      }),
    ).rejects.toThrow('échec métier');

    expect(mockClientQuery.mock.calls.map((c) => c[0])).toEqual(['BEGIN', 'ROLLBACK']);
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });

  it('ferme proprement le pool', async () => {
    mockEnd.mockClear();
    const pool = createPool('postgres://user:pass@localhost:5432/db');

    await pool.close();

    expect(mockEnd).toHaveBeenCalledTimes(1);
  });
});
