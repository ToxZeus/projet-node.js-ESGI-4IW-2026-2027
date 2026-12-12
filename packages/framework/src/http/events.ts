import { PassThrough } from 'node:stream';
import type { HttpResponse } from './response.ts';
import { stream } from './response.ts';

export interface ServerEvent {
  event: string;
  data: unknown;
}

export interface EventChannel {
  send: (event: ServerEvent) => void;
}

const openStreams = new Set<PassThrough>();

export const formatEvent = (event: ServerEvent): string => {
  return `event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`;
};

export const events = (setup: (channel: EventChannel) => () => void, keepAliveMs: number = 15000): HttpResponse => {
  const body = new PassThrough();
  const write = (text: string): void => {
    if (body.writable) {
      body.write(text);
    }
  };

  write(': ok\n\n');
  const cleanup = setup({ send: (event) => write(formatEvent(event)) });
  const timer = setInterval(() => write(': ping\n\n'), keepAliveMs);
  openStreams.add(body);
  body.once('close', () => {
    clearInterval(timer);
    openStreams.delete(body);
    cleanup();
  });

  return stream(body, 'text/event-stream', 200, {
    'Cache-Control': 'no-cache',
    'X-Accel-Buffering': 'no',
    Connection: 'close',
  });
};

export const closeEventStreams = (): void => {
  for (const body of openStreams) {
    body.end();
  }
};
