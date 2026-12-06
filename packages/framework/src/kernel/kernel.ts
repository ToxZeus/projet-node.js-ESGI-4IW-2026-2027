import type { Server } from 'node:http';
import { createServer } from 'node:http';
import type { Config } from '../config/config.ts';
import { validateConfig } from '../config/validate-config.ts';
import type { DatabasePool } from '../db/pool.ts';
import { createPool } from '../db/pool.ts';
import { handleRequest } from '../routing/pipeline.ts';
import type { Middleware } from '../routing/router.ts';
import { Route } from '../routing/routes.ts';

export interface KernelOptions {
  config: Config;
  routes: () => void;
  middlewares?: Middleware[];
}

export interface ListenOptions {
  host?: string;
  port?: number;
}

export interface ListenAddress {
  host: string;
  port: number;
}

export type StopHook = () => void | Promise<void>;

export interface Kernel {
  readonly config: Config;
  readonly db: DatabasePool;
  readonly booted: boolean;
  readonly running: boolean;
  boot: () => Promise<void>;
  start: (options?: ListenOptions) => Promise<ListenAddress>;
  stop: () => Promise<void>;
  onStop: (hook: StopHook) => void;
}

const listen = (server: Server, host: string, port: number): Promise<ListenAddress> => {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      reject(error);
    };

    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      const address = server.address();
      const resolvedPort = address !== null && typeof address === 'object' ? address.port : port;
      resolve({ host, port: resolvedPort });
    });
  });
};

const close = (server: Server): Promise<void> => {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error !== undefined) {
        reject(error);
        return;
      }
      resolve();
    });
    server.closeIdleConnections();
  });
};

export const createKernel = (options: KernelOptions): Kernel => {
  const { config, routes } = options;
  const middlewares = options.middlewares ?? [];
  const production = config.nodeEnv === 'production';
  const hooks: StopHook[] = [];

  let db: DatabasePool | null = null;
  let server: Server | null = null;

  const boot = async (): Promise<void> => {
    if (db !== null) {
      return;
    }

    validateConfig(config);

    Route.clear();
    Route.setDefaultVersion(config.apiDefaultVersion);
    routes();

    const pool = createPool(config.databaseUrl);
    try {
      await pool.query('SELECT 1');
    } catch (error) {
      await pool.close();
      throw error;
    }
    db = pool;
  };

  const start = async (listenOptions: ListenOptions = {}): Promise<ListenAddress> => {
    if (server !== null) {
      throw new Error('Le serveur est déjà démarré');
    }

    await boot();

    const created = createServer((request, response) => {
      void handleRequest(request, response, middlewares, production);
    });

    const address = await listen(created, listenOptions.host ?? config.host, listenOptions.port ?? config.port);
    server = created;
    return address;
  };

  const stop = async (): Promise<void> => {
    if (server !== null) {
      const current = server;
      server = null;
      await close(current);
    }

    for (const hook of hooks) {
      await hook();
    }

    if (db !== null) {
      const current = db;
      db = null;
      await current.close();
    }
  };

  return {
    config,
    get db(): DatabasePool {
      if (db === null) {
        throw new Error("La base de données n'est pas ouverte : appeler boot() ou start() avant");
      }
      return db;
    },
    get booted(): boolean {
      return db !== null;
    },
    get running(): boolean {
      return server !== null;
    },
    boot,
    start,
    stop,
    onStop: (hook) => {
      hooks.push(hook);
    },
  };
};
