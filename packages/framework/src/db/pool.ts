import { Pool } from 'pg';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number | null;
}

export interface DatabaseClient {
  query: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<QueryResult<T>>;
}

export interface DatabasePool extends DatabaseClient {
  transaction: <T>(callback: (client: DatabaseClient) => Promise<T>) => Promise<T>;
  close: () => Promise<void>;
}

// Délai maximal pour obtenir une connexion : sans lui, pg attend indéfiniment une base injoignable.
const CONNECTION_TIMEOUT_MS = 5000;

export const createPool = (databaseUrl: string): DatabasePool => {
  const pool = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: CONNECTION_TIMEOUT_MS });

  // Une connexion inactive coupée par la base (redémarrage, arrêt) émet « error » sur le pool. Sans écouteur,
  // Node arrête tout le processus. Le pool écarte la connexion morte ; la requête suivante se reconnecte.
  pool.on('error', (error) => {
    console.error(`Connexion à la base perdue : ${error.message}`);
  });

  const query = async <T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<QueryResult<T>> => {
    const result = await pool.query(sql, params);
    return {
      rows: result.rows as T[],
      rowCount: result.rowCount,
    };
  };

  const transaction = async <T>(callback: (client: DatabaseClient) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    const txClient: DatabaseClient = {
      query: async <R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<R>> => {
        const result = await client.query(sql, params);
        return {
          rows: result.rows as R[],
          rowCount: result.rowCount,
        };
      },
    };

    try {
      await client.query('BEGIN');
      const result = await callback(txClient);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  };

  const close = async (): Promise<void> => {
    await pool.end();
  };

  return { query, transaction, close };
};
