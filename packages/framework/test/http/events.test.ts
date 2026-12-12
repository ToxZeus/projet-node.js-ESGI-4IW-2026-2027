import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import type { EventChannel } from '../../src/http/events.ts';
import { closeEventStreams, events, formatEvent } from '../../src/http/events.ts';
import { sendResponse } from '../../src/http/response.ts';

let server: Server | null = null;

const serve = async (setup: (channel: EventChannel) => () => void, keepAliveMs?: number): Promise<string> => {
  server = createServer((_request, response) => {
    sendResponse(response, events(setup, keepAliveMs));
  });
  await new Promise<void>((resolve) => {
    server?.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = address !== null && typeof address === 'object' ? address.port : 0;
  return `http://127.0.0.1:${port}/`;
};

const readUntil = async (reader: ReadableStreamDefaultReader<Uint8Array>, expected: string): Promise<string> => {
  const decoder = new TextDecoder();
  let text = '';
  while (!text.includes(expected)) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text;
};

afterEach(async () => {
  closeEventStreams();
  const current = server;
  server = null;
  if (current !== null) {
    current.closeAllConnections();
    await new Promise<void>((resolve) => {
      current.close(() => resolve());
    });
  }
});

describe('formatEvent', () => {
  it('écrit le nom de l’événement et ses données en JSON, puis une ligne vide', () => {
    expect(formatEvent({ event: 'step.created', data: { title: 'Reykjavik' } })).toBe(
      'event: step.created\ndata: {"title":"Reykjavik"}\n\n',
    );
  });
});

describe('events', () => {
  it('répond en flux d’événements avec ses en-têtes, sans que le contrôleur les écrive', () => {
    const response = events(() => () => {});

    expect(response.status).toBe(200);
    expect(response.format).toBe('stream');
    expect(response.headers).toEqual({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'X-Accel-Buffering': 'no',
      Connection: 'close',
    });
    (response.body as Readable).destroy();
  });

  it('envoie les événements, puis prévient le contrôleur à la fermeture', async () => {
    let closed = 0;
    let channel: EventChannel | null = null;
    const url = await serve((opened) => {
      channel = opened;
      return () => {
        closed += 1;
      };
    });

    const response = await fetch(url);
    const reader = response.body!.getReader();
    await readUntil(reader, ': ok\n\n');
    channel!.send({ event: 'step.created', data: { id: 1 } });
    const received = await readUntil(reader, '\n\n');
    closeEventStreams();
    const end = await reader.read();

    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(received).toBe('event: step.created\ndata: {"id":1}\n\n');
    expect(end.done).toBe(true);
    await expect.poll(() => closed).toBe(1);
    channel!.send({ event: 'ignore', data: 'flux fermé' });
  });

  it('garde la connexion vivante avec un commentaire régulier', async () => {
    const url = await serve(() => () => {}, 10);

    const response = await fetch(url);
    const text = await readUntil(response.body!.getReader(), ': ping\n\n');

    expect(text).toContain(': ping\n\n');
  });

  it('prévient le contrôleur quand le client se déconnecte', async () => {
    let closed = 0;
    const url = await serve(() => {
      return () => {
        closed += 1;
      };
    });
    const controller = new AbortController();

    const response = await fetch(url, { signal: controller.signal });
    controller.abort();

    expect(response.status).toBe(200);
    await expect.poll(() => closed).toBe(1);
  });
});
