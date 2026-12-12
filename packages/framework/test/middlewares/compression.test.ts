import { createServer, request } from 'node:http';
import type { IncomingHttpHeaders, Server } from 'node:http';
import { Readable } from 'node:stream';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findHeader } from '../../src/http/headers.ts';
import { json, stream, text } from '../../src/http/response.ts';
import type { CompressionOptions, Encoding } from '../../src/middlewares/compression.ts';
import { compression, compressionStats, negotiateEncoding, resetCompressionStats } from '../../src/middlewares/compression.ts';
import { handleRequest } from '../../src/routing/pipeline.ts';
import type { Middleware } from '../../src/routing/router.ts';
import { Route } from '../../src/routing/routes.ts';

const ALL: Encoding[] = ['br', 'gzip', 'deflate'];

// Corps JSON répétitif, bien au-dessus du seuil par défaut (1 Ko) : il se compresse fortement.
const BIG = { journeys: Array.from({ length: 100 }, (_, index) => ({ id: index, title: 'Carnet de voyage en Islande', visibility: 'public' })) };
const BIG_TEXT = JSON.stringify(BIG);

interface RawResult {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

let server: Server | null = null;
let port = 0;

const startServer = async (middlewares: Middleware[]): Promise<void> => {
  server = createServer((req, res) => handleRequest(req, res, middlewares, true));
  await new Promise<void>((resolve) => {
    server?.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  port = address !== null && typeof address === 'object' ? address.port : 0;
};

// Requête brute : fetch enverrait son propre Accept-Encoding et décompresserait la réponse lui-même.
const get = (path: string, acceptEncoding?: string): Promise<RawResult> => {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (acceptEncoding !== undefined) {
      headers['Accept-Encoding'] = acceptEncoding;
    }
    const req = request({ host: '127.0.0.1', port, path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) });
      });
    });
    req.on('error', reject);
    req.end();
  });
};

const withCompression = async (options?: CompressionOptions, before: Middleware[] = []): Promise<void> => {
  await startServer([...before, compression(options)]);
};

beforeEach(() => {
  resetCompressionStats();
});

afterEach(async () => {
  Route.clear();
  const current = server;
  server = null;
  if (current !== null) {
    await new Promise<void>((resolve) => {
      current.close(() => resolve());
    });
  }
});

describe('negotiateEncoding', () => {
  it.each([
    [undefined, null],
    ['', null],
    ['gzip', 'gzip'],
    ['GZIP', 'gzip'],
    ['gzip, deflate, br', 'br'],
    ['gzip;q=1, br;q=0.5', 'gzip'],
    ['br;q=0, gzip', 'gzip'],
    ['*', 'br'],
    ['*;q=0', null],
    ['identity', null],
    ['gzip;q=abc', null],
    [' , gzip', 'gzip'],
    ['br;level=1', 'br'],
    ['deflate;q=0.9, *;q=0.1', 'deflate'],
  ])('« %s » donne %s', (header, expected) => {
    expect(negotiateEncoding(header, ALL)).toBe(expected);
  });

  it('ne propose que les encodages supportés par le serveur', () => {
    expect(negotiateEncoding('br', ['gzip'])).toBeNull();
  });
});

describe('compression', () => {
  it.each([
    ['gzip', gunzipSync],
    ['br', brotliDecompressSync],
    ['deflate', inflateSync],
  ] as const)('compresse une réponse JSON en %s, sans Content-Length, avec Vary', async (encoding, decompress) => {
    Route.get('/journeys', () => json(BIG));
    await withCompression();

    const result = await get('/v1/journeys', encoding);

    expect(result.status).toBe(200);
    expect(result.headers['content-encoding']).toBe(encoding);
    expect(result.headers['content-length']).toBeUndefined();
    expect(result.headers.vary).toBe('Accept-Encoding');
    expect(result.body.length).toBeLessThan(BIG_TEXT.length);
    expect(JSON.parse(decompress(result.body).toString())).toEqual(BIG);
  });

  it('ne compresse pas sous le seuil, mais indique Vary', async () => {
    Route.get('/petit', () => json({ ok: true }));
    await withCompression();

    const result = await get('/v1/petit', 'gzip');

    expect(result.headers['content-encoding']).toBeUndefined();
    expect(result.headers.vary).toBe('Accept-Encoding');
    expect(JSON.parse(result.body.toString())).toEqual({ ok: true });
  });

  it('respecte un seuil et une liste d’encodages configurés', async () => {
    Route.get('/petit', () => text('x'.repeat(100)));
    await withCompression({ threshold: 50, encodings: ['gzip'] });

    const compressed = await get('/v1/petit', 'br, gzip;q=0.5');
    const refused = await get('/v1/petit', 'br');

    expect(compressed.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(compressed.body).toString()).toBe('x'.repeat(100));
    expect(refused.headers['content-encoding']).toBeUndefined();
  });

  it('ne compresse pas si le client n’envoie pas Accept-Encoding', async () => {
    Route.get('/journeys', () => json(BIG));
    await withCompression();

    const result = await get('/v1/journeys');

    expect(result.headers['content-encoding']).toBeUndefined();
    expect(result.body.toString()).toBe(BIG_TEXT);
  });

  it('ne compresse pas sans le middleware, et n’ajoute pas Vary', async () => {
    Route.get('/journeys', () => json(BIG));
    await startServer([]);

    const result = await get('/v1/journeys', 'gzip');

    expect(result.headers['content-encoding']).toBeUndefined();
    expect(result.headers.vary).toBeUndefined();
  });

  it('ne recompresse pas les images, déjà compressées', async () => {
    const image = Buffer.alloc(5000, 1);
    Route.get('/photo', () => stream(Readable.from([image]), 'image/png', 200, { 'Content-Length': String(image.length) }));
    await withCompression();

    const result = await get('/v1/photo', 'gzip');

    expect(result.headers['content-encoding']).toBeUndefined();
    expect(result.headers['content-length']).toBe('5000');
    expect(result.body).toEqual(image);
  });

  it('compresse un flux texte et retire sa taille annoncée', async () => {
    Route.get('/notes', () => stream(Readable.from([BIG_TEXT]), 'text/plain', 200, { 'content-length': String(BIG_TEXT.length) }));
    await withCompression();

    const result = await get('/v1/notes', 'gzip');

    expect(result.headers['content-encoding']).toBe('gzip');
    expect(result.headers['content-length']).toBeUndefined();
    expect(gunzipSync(result.body).toString()).toBe(BIG_TEXT);
  });

  it('ne compresse pas un flux d’événements, pour que chaque événement parte aussitôt', async () => {
    Route.get('/evenements', () => stream(Readable.from([BIG_TEXT]), 'text/event-stream'));
    await withCompression();

    const result = await get('/v1/evenements', 'gzip');

    expect(result.headers['content-encoding']).toBeUndefined();
    expect(result.body.toString()).toBe(BIG_TEXT);
  });

  it('compresse un flux de taille inconnue', async () => {
    Route.get('/flux', () => stream(Readable.from(['petit']), 'text/plain'));
    await withCompression();

    const result = await get('/v1/flux', 'gzip');

    expect(result.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(result.body).toString()).toBe('petit');
  });

  it('ne compresse pas un flux sans type de contenu', async () => {
    Route.get('/brut', () => ({ status: 200, format: 'stream', headers: {}, body: Readable.from([BIG_TEXT]) }));
    await withCompression();

    const result = await get('/v1/brut', 'gzip');

    expect(result.headers['content-encoding']).toBeUndefined();
    expect(result.body.toString()).toBe(BIG_TEXT);
  });

  it('ne recompresse pas une réponse déjà encodée', async () => {
    const gz = Buffer.from('déjà compressé');
    Route.get('/deja', () => stream(Readable.from([gz]), 'text/plain', 200, { 'Content-Encoding': 'gzip' }));
    Route.get('/deja-entete', ({ response }) => {
      response.setHeader('Content-Encoding', 'br');
      return json(BIG);
    });
    await withCompression();

    const inHeaders = await get('/v1/deja', 'gzip');
    const onResponse = await get('/v1/deja-entete', 'gzip');

    expect(inHeaders.headers['content-encoding']).toBe('gzip');
    expect(inHeaders.body).toEqual(gz);
    expect(onResponse.headers['content-encoding']).toBe('br');
    expect(onResponse.body.toString()).toBe(BIG_TEXT);
  });

  it.each([
    ['Origin', 'Origin, Accept-Encoding'],
    ['Origin, accept-encoding', 'Origin, accept-encoding'],
    ['*', '*'],
    [['Origin', 'Cookie'], 'Origin, Cookie, Accept-Encoding'],
  ])('complète Vary sans écraser la valeur existante (%s)', async (existing, expected) => {
    const setVary: Middleware = async (ctx, next) => {
      ctx.response.setHeader('Vary', existing);
      await next();
    };
    Route.get('/journeys', () => json(BIG));
    await withCompression(undefined, [setVary]);

    const result = await get('/v1/journeys', 'gzip');

    expect(result.headers.vary).toBe(expected);
  });

  it('compresse aussi les réponses d’erreur volumineuses', async () => {
    Route.get('/erreur', () => json(BIG, 422));
    await withCompression();

    const result = await get('/v1/erreur', 'gzip');

    expect(result.status).toBe(422);
    expect(JSON.parse(gunzipSync(result.body).toString())).toEqual(BIG);
  });

  it('compte les octets avant et après compression, et se remet à zéro', async () => {
    Route.get('/journeys', () => json(BIG));
    Route.get('/petit', () => json({ ok: true }));
    await withCompression();

    const first = await get('/v1/journeys', 'gzip');
    await get('/v1/journeys', 'br');
    await get('/v1/petit', 'gzip');

    const stats = compressionStats();
    expect(stats.responses).toBe(2);
    expect(stats.originalBytes).toBe(BIG_TEXT.length * 2);
    expect(stats.compressedBytes).toBeGreaterThanOrEqual(first.body.length);
    expect(stats.compressedBytes).toBeLessThan(stats.originalBytes / 5);

    resetCompressionStats();
    expect(compressionStats()).toEqual({ responses: 0, originalBytes: 0, compressedBytes: 0 });
  });
});

describe('findHeader', () => {
  it('trouve un en-tête quelle que soit la casse de son nom', () => {
    expect(findHeader({ 'Content-Type': 'text/plain' }, 'content-type')).toBe('text/plain');
    expect(findHeader({ 'content-length': '10' }, 'Content-Length')).toBe('10');
    expect(findHeader({}, 'Vary')).toBeUndefined();
  });
});
