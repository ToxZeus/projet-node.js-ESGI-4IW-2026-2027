import { createServer } from 'node:http';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, createWriteStream: vi.fn(actual.createWriteStream) };
});

import { createWriteStream } from 'node:fs';
import { HttpError } from '../../src/http/errors.ts';
import { json } from '../../src/http/response.ts';
import type { UploadOptions } from '../../src/files/upload.ts';
import { parseMultipart, removeUploadedFiles, upload } from '../../src/files/upload.ts';
import { handleRequest } from '../../src/routing/pipeline.ts';
import type { Controller } from '../../src/routing/router.ts';
import { Route } from '../../src/routing/routes.ts';

const B = 'XyZ123';
const CONTENT_TYPE = `multipart/form-data; boundary=${B}`;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('donnees-png')]);

const field = (name: string, value: string): string => {
  return `--${B}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
};

const filePart = (name: string, filename: string, type: string, content: Buffer): Buffer => {
  return Buffer.concat([
    Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`),
    content,
    Buffer.from('\r\n'),
  ]);
};

const END = `--${B}--\r\n`;

const body = (...parts: (string | Buffer)[]): Buffer => {
  return Buffer.concat(parts.map((part) => (typeof part === 'string' ? Buffer.from(part) : part)));
};

const split = (data: Buffer, size: number): Buffer[] => {
  const chunks: Buffer[] = [];
  for (let index = 0; index < data.length; index += size) {
    chunks.push(data.subarray(index, index + size));
  }
  return chunks;
};

const source = (chunks: Buffer[], contentType: string = CONTENT_TYPE) => {
  return Object.assign(Readable.from(chunks), { headers: { 'content-type': contentType } });
};

let dir = '';
let options: UploadOptions;

const listDir = (): Promise<string[]> => readdir(dir);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'upload-'));
  options = {
    dir,
    maxBytes: 1000,
    allowedTypes: ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf', 'text/plain', 'application/octet-stream'],
  };
});

afterEach(async () => {
  Route.clear();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe('parseMultipart', () => {
  it('lit les champs texte et écrit le fichier sous un nom généré', async () => {
    const data = body(field('titre', 'Voyage en Islande'), filePart('photo', 'vacances.png', 'image/png', PNG), END);

    const result = await parseMultipart(source([data]), options);

    expect(result.fields).toEqual({ titre: 'Voyage en Islande' });
    expect(result.files).toHaveLength(1);
    const [file] = result.files;
    expect(file).toMatchObject({ field: 'photo', originalName: 'vacances.png', mimeType: 'image/png', size: PNG.length });
    expect(file.filename).toMatch(/^[0-9a-f-]{36}\.png$/);
    expect(file.path).toBe(join(dir, file.filename));
    expect(await readFile(file.path)).toEqual(PNG);
  });

  it('n’utilise jamais le nom d’origine dans le chemin', async () => {
    const data = body(filePart('photo', '../../../etc/passwd.png', 'image/png', PNG), END);

    const { files } = await parseMultipart(source([data]), options);

    expect(files[0].originalName).toBe('../../../etc/passwd.png');
    expect(await listDir()).toEqual([files[0].filename]);
  });

  it('reconstitue un corps reçu octet par octet, délimiteurs coupés compris', async () => {
    const value = 'ligne 1\r\n--XyZ12 ressemble au délimiteur';
    const data = body('préambule ignoré\r\n', field('description', value), filePart('doc', 'a.txt', 'text/plain', Buffer.from('bonjour')), END);

    const result = await parseMultipart(source(split(data, 1)), options);

    expect(result.fields).toEqual({ description: value });
    expect(await readFile(result.files[0].path, 'utf8')).toBe('bonjour');
    expect(result.files[0].filename).toMatch(/\.txt$/);
  });

  it('accepte les paramètres sans guillemets, les champs vides et le type par défaut', async () => {
    const data = body(
      `--${B}\r\nContent-Disposition: form-data; name=titre\r\n\r\n\r\n`,
      `--${B}\r\nContent-Disposition: form-data; name="note"; filename="note"\r\n\r\ntexte\r\n`,
      END,
    );

    const result = await parseMultipart(source([data]), options);

    expect(result.fields).toEqual({ titre: '' });
    expect(result.files[0].mimeType).toBe('text/plain');
  });

  it('ignore un champ fichier laissé vide', async () => {
    const data = body(filePart('photo', '', 'application/octet-stream', Buffer.alloc(0)), END);

    const result = await parseMultipart(source([data]), options);

    expect(result.files).toEqual([]);
    expect(await listDir()).toEqual([]);
  });

  it('donne un nom sans extension aux types inconnus', async () => {
    const data = body(filePart('blob', 'x.bin', 'application/octet-stream', Buffer.from([1, 2, 3])), END);

    const { files } = await parseMultipart(source([data]), options);

    expect(files[0].filename).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('écrit un gros fichier en plusieurs morceaux en respectant la contre-pression', async () => {
    const big = Buffer.alloc(200_000, 7);
    const data = body(filePart('blob', 'gros.bin', 'application/octet-stream', big), END);

    const { files } = await parseMultipart(source(split(data, 65_536)), { ...options, maxBytes: 300_000 });

    expect(files[0].size).toBe(big.length);
    expect(await readFile(files[0].path)).toEqual(big);
  });

  it('reprend la lecture quand le fichier se termine dans le morceau qui a saturé l’écriture', async () => {
    const big = Buffer.alloc(100_000, 3);
    const data = body(
      filePart('a', 'a.bin', 'application/octet-stream', big),
      filePart('b', 'b.bin', 'application/octet-stream', Buffer.from('suite')),
      END,
    );
    // Le premier morceau contient tout le fichier « a » et son délimiteur de fin : l'écriture sature,
    // puis le fichier est fermé dans le même morceau. La suite n'arrive qu'après la reprise de la lecture.
    const cut = data.indexOf(`--${B}\r\n`, 10) + `--${B}\r\n`.length;
    const first = data.subarray(0, cut);
    const rest = data.subarray(cut);

    const { files } = await parseMultipart(source([first, rest]), { ...options, maxBytes: 300_000 });

    expect(files.map((file) => file.size)).toEqual([big.length, 5]);
  });

  it.each([
    ['image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])],
    ['image/png', PNG],
    ['image/gif', Buffer.from('GIF87a....')],
    ['image/gif', Buffer.from('GIF89a....')],
    ['image/webp', Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8 ')],
    ['application/pdf', Buffer.from('%PDF-1.7')],
  ])('accepte un fichier %s dont le contenu correspond au type', async (type, content) => {
    const data = body(filePart('f', 'f', type, content), END);

    const { files } = await parseMultipart(source([data]), options);

    expect(files[0].mimeType).toBe(type);
  });

  describe('refus', () => {
    const expectRejection = async (promise: Promise<unknown>, status: number, code: string): Promise<void> => {
      const error = await promise.then(
        () => null,
        (reason: unknown) => reason,
      );
      expect(error).toBeInstanceOf(HttpError);
      expect(error).toMatchObject({ status, code });
      expect(await listDir()).toEqual([]);
    };

    it('refuse un corps qui n’est pas en multipart (415)', async () => {
      await expectRejection(parseMultipart(source([], 'application/json'), options), 415, 'UNSUPPORTED_MEDIA_TYPE');
      const noHeader = Object.assign(Readable.from([]), { headers: {} });
      await expectRejection(parseMultipart(noHeader, options), 415, 'UNSUPPORTED_MEDIA_TYPE');
    });

    it('refuse un délimiteur absent ou trop long (400)', async () => {
      await expectRejection(parseMultipart(source([], 'multipart/form-data'), options), 400, 'MALFORMED_MULTIPART');
      await expectRejection(parseMultipart(source([], 'multipart/form-data; boundary='), options), 400, 'MALFORMED_MULTIPART');
      const long = `multipart/form-data; boundary=${'x'.repeat(71)}`;
      await expectRejection(parseMultipart(source([], long), options), 400, 'MALFORMED_MULTIPART');
    });

    it('refuse un type non autorisé (415) avec le détail', async () => {
      const data = body(filePart('photo', 'virus.exe', 'application/x-msdownload', Buffer.from('MZ')), END);

      const error = await parseMultipart(source([data]), options).catch((reason: unknown) => reason);

      expect(error).toMatchObject({
        status: 415,
        code: 'UNSUPPORTED_FILE_TYPE',
        details: { field: 'photo', type: 'application/x-msdownload', allowed: options.allowedTypes },
      });
      expect(await listDir()).toEqual([]);
    });

    it('refuse un contenu qui ne correspond pas au type déclaré (415) et supprime le fichier', async () => {
      const data = body(filePart('photo', 'faux.png', 'image/png', Buffer.from('ceci n’est pas une image')), END);

      await expectRejection(parseMultipart(source([data]), options), 415, 'UNSUPPORTED_FILE_TYPE');
    });

    it('refuse un faux JPEG', async () => {
      const data = body(filePart('photo', 'faux.jpg', 'image/jpeg', Buffer.from([0xff, 0xd8, 0x00])), END);

      await expectRejection(parseMultipart(source([data]), options), 415, 'UNSUPPORTED_FILE_TYPE');
    });

    it('refuse un fichier trop volumineux (413) et supprime ce qui a été écrit', async () => {
      const data = body(filePart('blob', 'gros.bin', 'application/octet-stream', Buffer.alloc(5000)), END);

      await expectRejection(parseMultipart(source(split(data, 500)), options), 413, 'PAYLOAD_TOO_LARGE');
    });

    it('refuse un corps annoncé trop gros sans le lire (413)', async () => {
      const announced = Object.assign(Readable.from([]), {
        headers: { 'content-type': CONTENT_TYPE, 'content-length': '999999999' },
      });

      await expectRejection(parseMultipart(announced, options), 413, 'PAYLOAD_TOO_LARGE');
    });

    it('refuse un corps qui dépasse la taille totale, même sans longueur annoncée (413)', async () => {
      const many = Array.from({ length: 300 }, (_, index) => field(`f${index}`, 'abc'));
      const data = body(...many, END);

      await expectRejection(
        parseMultipart(source(split(data, 1000)), { ...options, maxBytes: 10, maxFiles: 1, maxFieldBytes: 10 }),
        413,
        'PAYLOAD_TOO_LARGE',
      );
    });

    it('refuse un champ texte trop long (413)', async () => {
      const data = body(field('resume', 'x'.repeat(50)), END);

      await expectRejection(parseMultipart(source([data]), { ...options, maxFieldBytes: 10 }), 413, 'FIELD_TOO_LARGE');
    });

    it('refuse trop de fichiers (413) et supprime les premiers', async () => {
      const data = body(filePart('a', 'a.png', 'image/png', PNG), filePart('b', 'b.png', 'image/png', PNG), END);

      await expectRejection(parseMultipart(source([data]), { ...options, maxFiles: 1 }), 413, 'TOO_MANY_FILES');
    });

    it.each([
      ['un délimiteur invalide', body(`--${B}XX`)],
      ['une ligne d’en-tête sans deux-points', body(`--${B}\r\nn’importe quoi\r\n\r\nvaleur\r\n`, END)],
      ['une partie sans nom', body(`--${B}\r\nContent-Type: text/plain\r\n\r\nvaleur\r\n`, END)],
      ['une partie qui n’est pas form-data', body(`--${B}\r\nContent-Disposition: attachment; name="x"\r\n\r\nvaleur\r\n`, END)],
      ['des en-têtes trop longs', body(`--${B}\r\nX-Long: ${'a'.repeat(9000)}`)],
      ['un corps tronqué', body(field('titre', 'Voyage'))],
      ['un fichier sans nom qui contient des données', body(filePart('photo', '', 'image/png', PNG), END)],
    ])('refuse %s (400)', async (_label, data) => {
      await expectRejection(parseMultipart(source([data]), options), 400, 'MALFORMED_MULTIPART');
    });

    it('supprime le fichier si l’envoi est interrompu (400)', async () => {
      const stream = new Readable({ read() {} });
      const request = Object.assign(stream, { headers: { 'content-type': CONTENT_TYPE } });
      const promise = parseMultipart(request, options);
      await vi.waitFor(() => {
        expect(stream.listenerCount('data')).toBe(1);
      });

      stream.push(body(filePart('photo', 'a.png', 'image/png', PNG)).subarray(0, 150));
      await vi.waitFor(async () => {
        expect(await listDir()).toHaveLength(1);
      });
      stream.destroy();

      await expectRejection(promise, 400, 'REQUEST_ABORTED');
    });

    it('propage une erreur de lecture de la requête', async () => {
      const stream = new Readable({ read() {} });
      const request = Object.assign(stream, { headers: { 'content-type': CONTENT_TYPE } });
      const promise = parseMultipart(request, options);
      await vi.waitFor(() => {
        expect(stream.listenerCount('data')).toBe(1);
      });

      stream.destroy(new Error('connexion perdue'));

      await expect(promise).rejects.toThrow('connexion perdue');
    });

    it('propage une erreur d’écriture sur disque et supprime le fichier', async () => {
      const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
      vi.mocked(createWriteStream).mockImplementationOnce((path, streamOptions) => {
        const stream = actual.createWriteStream(path, streamOptions);
        stream._write = (_chunk, _encoding, callback) => {
          callback(new Error('disque plein'));
        };
        return stream;
      });
      const data = body(filePart('photo', 'a.png', 'image/png', PNG), END);

      await expect(parseMultipart(source([data]), options)).rejects.toThrow('disque plein');
      expect(await listDir()).toEqual([]);
    });
  });
});

describe('removeUploadedFiles', () => {
  it('supprime les fichiers, même déjà absents', async () => {
    const path = join(dir, 'a.png');
    await writeFile(path, PNG);

    await removeUploadedFiles([
      { field: 'a', originalName: 'a.png', filename: 'a.png', path, mimeType: 'image/png', size: 1 },
      { field: 'b', originalName: 'b.png', filename: 'b.png', path: join(dir, 'absent.png'), mimeType: 'image/png', size: 1 },
    ]);

    expect(await listDir()).toEqual([]);
  });
});

describe('upload (middleware)', () => {
  const callServer = async (controller: Controller, form: FormData): Promise<{ status: number; body: unknown }> => {
    Route.post('/upload', controller).middleware(upload(options));
    const server = createServer((request, response) => handleRequest(request, response, [], true));
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });

    try {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('Adresse du serveur introuvable');
      }
      const response = await fetch(`http://127.0.0.1:${address.port}/v1/upload`, { method: 'POST', body: form });
      return { status: response.status, body: await response.json() };
    } finally {
      server.close();
    }
  };

  it('remplit ctx.body avec les champs et ctx.files avec les fichiers', async () => {
    const form = new FormData();
    form.append('titre', 'Voyage');
    form.append('photo', new Blob([PNG], { type: 'image/png' }), 'photo.png');

    const result = await callServer(({ body, files }) => json({ body, files: files.map((file) => file.originalName) }), form);

    expect(result).toEqual({ status: 200, body: { body: { titre: 'Voyage' }, files: ['photo.png'] } });
    expect(await listDir()).toHaveLength(1);
  });

  it('répond 413 au client et ne garde aucun fichier', async () => {
    const form = new FormData();
    form.append('photo', new Blob([Buffer.alloc(5000)], { type: 'application/octet-stream' }), 'gros.bin');

    const result = await callServer(() => json({}), form);

    expect(result.status).toBe(413);
    expect(result.body).toMatchObject({ error: { code: 'PAYLOAD_TOO_LARGE' } });
    expect(await listDir()).toEqual([]);
  });

  it('supprime les fichiers reçus si le contrôleur échoue', async () => {
    const form = new FormData();
    form.append('photo', new Blob([PNG], { type: 'image/png' }), 'photo.png');

    const result = await callServer(() => {
      throw new HttpError(422, 'VALIDATION_ERROR', 'Titre obligatoire');
    }, form);

    expect(result.status).toBe(422);
    expect(await listDir()).toEqual([]);
  });
});
