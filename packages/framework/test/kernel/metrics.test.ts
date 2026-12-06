import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import type { TrackedResponse } from '../../src/kernel/metrics.ts';
import { createMetrics } from '../../src/kernel/metrics.ts';

interface FakeResponse {
  response: TrackedResponse;
  finish: (status: number) => void;
}

// Réponse factice : seuls l'événement « close » et le statut sont lus par le collecteur.
const fakeResponse = (): FakeResponse => {
  const emitter = new EventEmitter();
  const response = Object.assign(emitter, { statusCode: 200 });
  return {
    response,
    finish: (status) => {
      response.statusCode = status;
      emitter.emit('close');
    },
  };
};

const fakeClock = () => {
  let now = 0;
  return {
    clock: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
};

describe('createMetrics', () => {
  it('part de zéro', () => {
    const metrics = createMetrics();

    const snapshot = metrics.snapshot();

    expect(snapshot.requests).toEqual({ total: 0, inFlight: 0, byStatus: {} });
    expect(snapshot.durationMs).toEqual({ average: 0, max: 0 });
    expect(snapshot.memory.rssBytes).toBeGreaterThan(0);
    expect(snapshot.memory.heapUsedBytes).toBeGreaterThan(0);
  });

  it('compte les requêtes en cours jusqu’à la fermeture de leur réponse', () => {
    const metrics = createMetrics();
    const first = fakeResponse();
    const second = fakeResponse();

    metrics.track(first.response);
    metrics.track(second.response);
    expect(metrics.snapshot().requests.inFlight).toBe(2);

    first.finish(200);
    expect(metrics.snapshot().requests).toEqual({ total: 1, inFlight: 1, byStatus: { '200': 1 } });
  });

  it('répartit les requêtes par statut', () => {
    const metrics = createMetrics();

    for (const status of [200, 200, 404, 429]) {
      const fake = fakeResponse();
      metrics.track(fake.response);
      fake.finish(status);
    }

    expect(metrics.snapshot().requests.byStatus).toEqual({ '200': 2, '404': 1, '429': 1 });
  });

  it('calcule les durées moyenne et maximale et le temps de fonctionnement', () => {
    const { clock, advance } = fakeClock();
    const metrics = createMetrics(clock);

    const fast = fakeResponse();
    metrics.track(fast.response);
    advance(10);
    fast.finish(200);

    const slow = fakeResponse();
    metrics.track(slow.response);
    advance(25.555);
    slow.finish(200);

    const snapshot = metrics.snapshot();
    expect(snapshot.durationMs).toEqual({ average: 17.78, max: 25.56 });
    expect(snapshot.uptimeSeconds).toBe(0.04);
  });

  it('remet les compteurs à zéro sans oublier les requêtes en cours', () => {
    const { clock, advance } = fakeClock();
    const metrics = createMetrics(clock);
    const done = fakeResponse();
    metrics.track(done.response);
    advance(5000);
    done.finish(500);
    const pending = fakeResponse();
    metrics.track(pending.response);

    metrics.reset();

    expect(metrics.snapshot()).toMatchObject({
      uptimeSeconds: 0,
      requests: { total: 0, inFlight: 1, byStatus: {} },
      durationMs: { average: 0, max: 0 },
    });
    pending.finish(200);
    expect(metrics.snapshot().requests).toEqual({ total: 1, inFlight: 0, byStatus: { '200': 1 } });
  });

  it('renvoie une copie de la répartition par statut', () => {
    const metrics = createMetrics();
    const fake = fakeResponse();
    metrics.track(fake.response);
    fake.finish(200);

    metrics.snapshot().requests.byStatus['200'] = 99;

    expect(metrics.snapshot().requests.byStatus).toEqual({ '200': 1 });
  });
});
