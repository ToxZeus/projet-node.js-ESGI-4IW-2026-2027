import type { Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { Config } from '../config/config.ts';
import { validateConfig } from '../config/validate-config.ts';
import type { DatabasePool } from '../db/pool.ts';
import { createPool } from '../db/pool.ts';
import { HttpError } from '../http/errors.ts';
import type { HttpResponse } from '../http/response.ts';
import { json } from '../http/response.ts';
import { createMetrics } from './metrics.ts';
import { handleRequest } from '../routing/pipeline.ts';
import type { Middleware } from '../routing/router.ts';
import { Route } from '../routing/routes.ts';

export interface KernelOptions {
  config: Config;
  routes: () => void;
  middlewares?: Middleware[];
  shutdownTimeoutMs?: number;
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
  stopOnSignals: (signals?: NodeJS.Signals[]) => () => void;
}

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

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

// Arrêt gracieux : le serveur refuse les nouvelles connexions, les requêtes en cours se terminent,
// et les connexions encore ouvertes après le délai sont coupées.
const close = (server: Server, timeoutMs: number): Promise<void> => {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      server.closeAllConnections();
    }, timeoutMs);

    server.close((error) => {
      clearTimeout(timer);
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
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const production = config.nodeEnv === 'production';
  const hooks: StopHook[] = [];

  let db: DatabasePool | null = null;
  let server: Server | null = null;
  const active = new Set<ServerResponse>();
  const metrics = createMetrics();

  const requireDb = (): DatabasePool => {
    if (db === null) {
      throw new Error("La base de données n'est pas ouverte : appeler boot() ou start() avant");
    }
    return db;
  };

  // Route d'état : l'API répond et la base est joignable (utilisée par le healthcheck du conteneur).
  const health = async (): Promise<HttpResponse> => {
    try {
      await requireDb().query('SELECT 1');
    } catch {
      throw new HttpError(503, 'SERVICE_UNAVAILABLE', 'Base de données indisponible');
    }
    return json({ status: 'ok', database: 'ok' });
  };

  const boot = async (): Promise<void> => {
    if (db !== null) {
      return;
    }

    validateConfig(config);

    Route.clear();
    Route.setDefaultVersion(config.apiDefaultVersion);
    routes();
    Route.get('/health', health).name('health');
    Route.get('/metrics', () => json(metrics.snapshot())).name('metrics');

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

    metrics.reset();
    const created = createServer((request, response) => {
      metrics.track(response);
      active.add(response);
      response.once('close', () => {
        active.delete(response);
      });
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
      // Les réponses encore en cours ferment leur connexion au lieu de la garder ouverte (keep-alive),
      // sinon l'arrêt attendrait que chaque client ferme la sienne.
      for (const response of active) {
        if (!response.headersSent) {
          response.setHeader('Connection', 'close');
        }
      }
      await close(current, shutdownTimeoutMs);
    }

    // La base est fermée même si un hook échoue, pour ne jamais laisser de connexion ouverte.
    try {
      for (const hook of hooks) {
        await hook();
      }
    } finally {
      if (db !== null) {
        const current = db;
        db = null;
        await current.close();
      }
    }
  };

  // Au premier signal, arrêt gracieux puis fin naturelle du processus (boucle d'événements vide).
  // Les écouteurs sont retirés aussitôt : un second signal garde son comportement par défaut et force l'arrêt.
  const stopOnSignals = (signals: NodeJS.Signals[] = ['SIGTERM', 'SIGINT']): (() => void) => {
    const remove = (): void => {
      for (const signal of signals) {
        process.off(signal, onSignal);
      }
    };

    const onSignal = (): void => {
      remove();
      stop().then(
        () => {
          process.exitCode = 0;
        },
        (error: unknown) => {
          console.error(error);
          process.exitCode = 1;
        },
      );
    };

    for (const signal of signals) {
      process.on(signal, onSignal);
    }

    return remove;
  };

  return {
    config,
    get db(): DatabasePool {
      return requireDb();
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
    stopOnSignals,
  };
};
