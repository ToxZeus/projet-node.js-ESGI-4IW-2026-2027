import { createServer, request } from 'node:http';
import type { Server } from 'node:http';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HttpError } from '../../src/http/errors.ts';
import { resolveSafePath, serveFile, serveFiles } from '../../src/files/serve.ts';
import { handleRequest } from '../../src/routing/pipeline.ts';
import { Route } from '../../src/routing/routes.ts';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

interface RawResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

let base = '';
let root = '';
let server: Server | null = null;
let port = 0;

// Requête HTTP brute : contrairement à fetch, le chemin est envoyé tel quel (« .. » n'est pas normalisé).
const get = (path: string): Promise<RawResult> => {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'GET', agent: false }, (res) => {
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

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'serve-'));
  root = join(base, 'uploads');
  await mkdir(join(root, 'covers'), { recursive: true });
  await writeFile(join(root, 'covers', 'photo.png'), PNG);
  await writeFile(join(root, 'notes.TXT'), 'bonjour');
  await writeFile(join(root, 'donnees.bin'), Buffer.from([0, 1, 2]));
  await writeFile(join(base, 'secret.txt'), 'ne doit jamais sortir');

  Route.get('/files/{path*}', serveFiles(root));
  server = createServer((req, res) => handleRequest(req, res, [], true));
  await new Promise<void>((resolve) => {
    server?.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  port = address !== null && typeof address === 'object' ? address.port : 0;
});

afterEach(async () => {
  Route.clear();
  await new Promise<void>((resolve) => {
    server?.close(() => resolve());
  });
  server = null;
  await rm(base, { recursive: true, force: true });
});

describe('resolveSafePath', () => {
  it('résout un chemin relatif dans la racine', () => {
    expect(resolveSafePath(root, 'covers/photo.png')).toBe(join(root, 'covers', 'photo.png'));
  });

  it.each([
    ['vide', ''],
    ['remontée', '../secret.txt'],
    ['remontée au milieu', 'covers/../../secret.txt'],
    ['segment « . »', './covers/photo.png'],
    ['segment vide', 'covers//photo.png'],
    ['barre finale', 'covers/'],
    ['chemin absolu', '/etc/passwd'],
    ['antislash', '..\\secret.txt'],
    ['octet nul', 'photo.png\0.txt'],
    ['lecteur Windows', 'C:/Windows/win.ini'],
    ['flux NTFS', 'notes.txt:cache'],
  ])('refuse un chemin forgé : %s', (_label, path) => {
    expect(() => resolveSafePath(root, path)).toThrow(HttpError);
    expect(() => resolveSafePath(root, path)).toThrow('Chemin de fichier invalide');
  });
});

describe('serveFile', () => {
  it('sert un fichier en flux avec son type, sa taille et nosniff', async () => {
    const result = await get('/v1/files/covers/photo.png');

    expect(result.status).toBe(200);
    expect(result.headers['content-type']).toBe('image/png');
    expect(result.headers['content-length']).toBe(String(PNG.length));
    expect(result.headers['x-content-type-options']).toBe('nosniff');
    expect(result.body).toEqual(PNG);
  });

  it('reconnaît l’extension sans tenir compte de la casse', async () => {
    const result = await get('/v1/files/notes.TXT');

    expect(result.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(result.body.toString()).toBe('bonjour');
  });

  it('sert un type inconnu en application/octet-stream', async () => {
    const result = await get('/v1/files/donnees.bin');

    expect(result.headers['content-type']).toBe('application/octet-stream');
  });

  it.each([['/v1/files/../secret.txt'], ['/v1/files/%2e%2e/secret.txt']])(
    'ne sert pas %s : l’URL est normalisée avant le routage, aucune route ne correspond (404)',
    async (path) => {
      const result = await get(path);

      expect(result.status).toBe(404);
      expect(result.body.toString()).not.toContain('ne doit jamais sortir');
    },
  );

  it.each([
    ['/v1/files/covers/..%2F..%2Fsecret.txt'],
    ['/v1/files/..%5Csecret.txt'],
    ['/v1/files/%2Fetc%2Fpasswd'],
    ['/v1/files/photo.png%00.txt'],
  ])('refuse le chemin forgé %s sans rien divulguer (400)', async (path) => {
    const result = await get(path);

    expect(result.status).toBe(400);
    expect(JSON.parse(result.body.toString())).toEqual({
      error: { code: 'INVALID_PATH', message: 'Chemin de fichier invalide', details: null },
    });
  });

  it('refuse un lien symbolique qui sort de la racine', async () => {
    await mkdir(join(base, 'dehors'));
    await writeFile(join(base, 'dehors', 'secret.txt'), 'secret');
    await symlink(join(base, 'dehors'), join(root, 'lien'), 'junction');

    const result = await get('/v1/files/lien/secret.txt');

    expect(result.status).toBe(400);
  });

  it('répond 404 pour un fichier absent ou un dossier', async () => {
    expect((await get('/v1/files/absent.png')).status).toBe(404);
    expect((await get('/v1/files/covers')).status).toBe(404);
  });

  it('répond 404 si le dossier racine n’existe pas', async () => {
    await expect(serveFile(join(base, 'inexistant'), 'photo.png')).rejects.toMatchObject({ status: 404 });
  });

  it('lit le paramètre de route indiqué', async () => {
    Route.get('/medias/{chemin*}', serveFiles(root, 'chemin'));
    Route.get('/mauvais/{path*}', serveFiles(root, 'autre'));

    expect((await get('/v1/medias/covers/photo.png')).status).toBe(200);
    expect((await get('/v1/mauvais/covers/photo.png')).status).toBe(400);
  });
});
