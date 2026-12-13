import type { Server } from 'node:http';
import { createServer, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import type { Config } from '../config/config.ts';
import { validateConfig } from '../config/validate-config.ts';
import type { DatabasePool } from '../db/pool.ts';
import { createPool } from '../db/pool.ts';
import { HttpError, toErrorBody } from '../http/errors.ts';
import { closeEventStreams } from '../http/events.ts';
import { closeWebSockets, endSocket } from '../http/websocket.ts';
import type { HttpResponse } from '../http/response.ts';
import { json, sendResponse } from '../http/response.ts';
import { createMetrics } from './metrics.ts';
import { handleRequest, handleUpgrade } from '../routing/pipeline.ts';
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
  readonly suspended: boolean;
  readonly address: ListenAddress | null;
  boot: () => Promise<void>;
  start: (options?: ListenOptions) => Promise<ListenAddress>;
  stop: () => Promise<void>;
  suspend: () => void;
  resume: () => void;
  changeAddress: (options: ListenOptions) => Promise<ListenAddress>;
  onStop: (hook: StopHook) => void;
  stopOnSignals: (signals?: NodeJS.Signals[]) => () => void;
}

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 10_000;

// Pendant une suspension, le client est invité à réessayer après ce délai (en secondes).
const SUSPENDED_RETRY_AFTER_SECONDS = 30;

interface Listening {
  server: Server;
  address: ListenAddress;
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
  let listening: Listening | null = null;
  let suspended = false;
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

  // Serveur suspendu : chaque requête reçoit un 503 au format d'erreur unique, sans passer par les routes.
  // Le processus, la base et les connexions restent ouverts : la reprise est immédiate.
  const rejectSuspended = (response: ServerResponse): void => {
    sendResponse(response, {
      status: 503,
      format: 'json',
      headers: { 'Retry-After': String(SUSPENDED_RETRY_AFTER_SECONDS) },
      body: toErrorBody(new HttpError(503, 'SERVICE_UNAVAILABLE', 'Serveur suspendu, réessayez plus tard')),
    });
  };

  const createHttpServer = (): Server => {
    const server = createServer((request, response) => {
      metrics.track(response);
      active.add(response);
      response.once('close', () => {
        active.delete(response);
      });
      if (suspended) {
        rejectSuspended(response);
        return;
      }
      void handleRequest(request, response, middlewares, production);
    });

    server.on('upgrade', (request, socket, head) => {
      if (suspended) {
        const response = new ServerResponse(request);
        response.assignSocket(socket as Socket);
        response.setHeader('Connection', 'close');
        response.once('finish', () => {
          endSocket(socket);
        });
        rejectSuspended(response);
        return;
      }
      void handleUpgrade(request, socket, head, middlewares, production);
    });

    return server;
  };

  const listenOn = async (host: string, port: number): Promise<ListenAddress> => {
    const created = createHttpServer();
    const address = await listen(created, host, port);
    listening = { server: created, address };
    return address;
  };

  // Ferme le serveur HTTP sans toucher à la base : les requêtes en cours se terminent.
  const closeServer = async (): Promise<void> => {
    if (listening === null) {
      return;
    }
    const current = listening.server;
    listening = null;
    closeEventStreams();
    closeWebSockets(1001, 'Serveur en cours d’arrêt');
    // Les réponses encore en cours ferment leur connexion au lieu de la garder ouverte (keep-alive),
    // sinon l'arrêt attendrait que chaque client ferme la sienne.
    for (const response of active) {
      if (!response.headersSent) {
        response.setHeader('Connection', 'close');
      }
    }
    await close(current, shutdownTimeoutMs);
  };

  const requireListening = (): Listening => {
    if (listening === null) {
      throw new Error("Le serveur n'est pas démarré");
    }
    return listening;
  };

  const start = async (listenOptions: ListenOptions = {}): Promise<ListenAddress> => {
    if (listening !== null) {
      throw new Error('Le serveur est déjà démarré');
    }

    await boot();

    metrics.reset();
    suspended = false;
    return listenOn(listenOptions.host ?? config.host, listenOptions.port ?? config.port);
  };

  // Déplace l'écoute sur une autre adresse ou un autre port, sans fermer la base ni réenregistrer les routes.
  // Si la nouvelle adresse est indisponible (port déjà pris...), le serveur revient sur l'ancienne et l'erreur
  // est propagée : il n'est jamais laissé arrêté par un changement raté.
  const changeAddress = async (listenOptions: ListenOptions): Promise<ListenAddress> => {
    const previous = requireListening().address;
    await closeServer();
    try {
      return await listenOn(listenOptions.host ?? previous.host, listenOptions.port ?? previous.port);
    } catch (error) {
      await listenOn(previous.host, previous.port);
      throw error;
    }
  };

  const suspend = (): void => {
    requireListening();
    suspended = true;
  };

  const resume = (): void => {
    suspended = false;
  };

  const stop = async (): Promise<void> => {
    await closeServer();
    suspended = false;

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
      return listening !== null;
    },
    get suspended(): boolean {
      return suspended;
    },
    get address(): ListenAddress | null {
      return listening === null ? null : listening.address;
    },
    boot,
    start,
    stop,
    suspend,
    resume,
    changeAddress,
    onStop: (hook) => {
      hooks.push(hook);
    },
    stopOnSignals,
  };
};
