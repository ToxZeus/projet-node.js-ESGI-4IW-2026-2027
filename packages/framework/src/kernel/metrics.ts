import type { CompressionStats } from '../middlewares/compression.ts';
import { compressionStats, resetCompressionStats } from '../middlewares/compression.ts';

// Ce que le collecteur lit d'une réponse : son statut, et l'événement de fermeture (ServerResponse convient).
export interface TrackedResponse {
  statusCode: number;
  once: (event: 'close', listener: () => void) => unknown;
}

export interface MetricsSnapshot {
  uptimeSeconds: number;
  requests: {
    total: number;
    inFlight: number;
    byStatus: Record<string, number>;
  };
  durationMs: {
    average: number;
    max: number;
  };
  memory: {
    rssBytes: number;
    heapUsedBytes: number;
  };
  // Effet de la compression : octets avant et après, cumulés sur les réponses compressées.
  compression: CompressionStats;
}

export interface Metrics {
  track: (response: TrackedResponse) => void;
  snapshot: () => MetricsSnapshot;
  reset: () => void;
}

export type Clock = () => number;

const round = (value: number): number => {
  return Math.round(value * 100) / 100;
};

// Collecteur en mémoire : chaque requête est comptée à la fermeture de sa réponse,
// y compris les 404, 405, 429 et 500 produits par le routeur et les middlewares.
export const createMetrics = (clock: Clock = () => performance.now()): Metrics => {
  let startedAt = clock();
  let total = 0;
  let inFlight = 0;
  let totalDuration = 0;
  let maxDuration = 0;
  let byStatus: Record<string, number> = {};

  const track = (response: TrackedResponse): void => {
    const start = clock();
    inFlight += 1;

    response.once('close', () => {
      const duration = clock() - start;
      const status = String(response.statusCode);
      inFlight -= 1;
      total += 1;
      totalDuration += duration;
      maxDuration = Math.max(maxDuration, duration);
      byStatus[status] = (byStatus[status] ?? 0) + 1;
    });
  };

  const snapshot = (): MetricsSnapshot => {
    const memory = process.memoryUsage();
    return {
      uptimeSeconds: round((clock() - startedAt) / 1000),
      requests: { total, inFlight, byStatus: { ...byStatus } },
      durationMs: {
        average: total === 0 ? 0 : round(totalDuration / total),
        max: round(maxDuration),
      },
      memory: { rssBytes: memory.rss, heapUsedBytes: memory.heapUsed },
      compression: compressionStats(),
    };
  };

  // Remet les compteurs à zéro. Les requêtes en cours restent comptées : elles décrémenteront à leur fermeture.
  const reset = (): void => {
    startedAt = clock();
    resetCompressionStats();
    total = 0;
    totalDuration = 0;
    maxDuration = 0;
    byStatus = {};
  };

  return { track, snapshot, reset };
};
