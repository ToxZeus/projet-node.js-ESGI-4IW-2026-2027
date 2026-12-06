import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import type { HttpResponse } from '../../src/http/response.ts';
import { html, json, registerFormat, resetFormats, respond, sendResponse, stream, text, xml } from '../../src/http/response.ts';

interface Result {
  status: number;
  headers: Headers;
  body: string;
}

const callServer = async (handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<Result> => {
  const server = createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });

  try {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Adresse du serveur introuvable');
    }
    const result = await fetch(`http://127.0.0.1:${address.port}/`);
    return {
      status: result.status,
      headers: result.headers,
      body: await result.text(),
    };
  } finally {
    server.close();
  }
};

const sendOrFail = (response: ServerResponse, result: HttpResponse): void => {
  try {
    sendResponse(response, result);
  } catch (error) {
    response.writeHead(500);
    response.end(error instanceof Error ? error.message : String(error));
  }
};

describe('respond', () => {
  it('est en JSON avec un statut 200 par défaut', () => {
    expect(respond({ id: 1 })).toEqual({ status: 200, format: 'json', headers: {}, body: { id: 1 } });
  });

  it('prépare chaque format', () => {
    expect(json({ id: 1 }, 201).format).toBe('json');
    expect(text('bonjour').format).toBe('text');
    expect(html('<p>bonjour</p>').format).toBe('html');
    expect(xml('<id>1</id>').format).toBe('xml');
  });
});

describe('sendResponse', () => {
  afterEach(() => {
    resetFormats();
  });

  it('envoie du JSON', async () => {
    const result = await callServer((_request, response) => {
      sendResponse(response, json({ id: 1 }, 201));
    });

    expect(result.status).toBe(201);
    expect(result.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(JSON.parse(result.body)).toEqual({ id: 1 });
  });

  it('envoie du texte, du HTML et du XML', async () => {
    const textResult = await callServer((_request, response) => {
      sendResponse(response, text('bonjour'));
    });
    const htmlResult = await callServer((_request, response) => {
      sendResponse(response, html('<p>bonjour</p>'));
    });
    const xmlResult = await callServer((_request, response) => {
      sendResponse(response, xml('<id>1</id>'));
    });

    expect(textResult.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(textResult.body).toBe('bonjour');
    expect(htmlResult.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(htmlResult.body).toBe('<p>bonjour</p>');
    expect(xmlResult.headers.get('content-type')).toBe('application/xml; charset=utf-8');
    expect(xmlResult.body).toBe('<id>1</id>');
  });

  it('ajoute les en-têtes de la réponse', async () => {
    const result = await callServer((_request, response) => {
      sendResponse(response, { ...json({ id: 1 }, 201), headers: { Location: '/articles/1' } });
    });

    expect(result.headers.get('location')).toBe('/articles/1');
  });

  it('accepte un format ajouté', async () => {
    registerFormat('csv', {
      contentType: 'text/csv; charset=utf-8',
      serialize: (body) => (Array.isArray(body) ? body.join(',') : ''),
    });

    const result = await callServer((_request, response) => {
      sendResponse(response, respond(['a', 'b'], 200, 'csv'));
    });

    expect(result.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(result.body).toBe('a,b');
  });

  it('refuse un format inconnu', async () => {
    const result = await callServer((_request, response) => {
      sendOrFail(response, respond('bonjour', 200, 'inconnu'));
    });

    expect(result.status).toBe(500);
    expect(result.body).toBe('Format de réponse inconnu : inconnu');
  });

  it('oublie les formats ajoutés après remise à zéro', async () => {
    registerFormat('csv', { contentType: 'text/csv', serialize: String });
    resetFormats();

    const result = await callServer((_request, response) => {
      sendOrFail(response, respond('a', 200, 'csv'));
    });

    expect(result.body).toBe('Format de réponse inconnu : csv');
  });

  it('n’envoie la réponse qu’une seule fois', async () => {
    const result = await callServer((_request, response) => {
      sendResponse(response, text('première'));
      sendResponse(response, text('seconde', 500));
    });

    expect(result.status).toBe(200);
    expect(result.body).toBe('première');
  });

  it('envoie un flux avec son type de contenu et ses en-têtes', async () => {
    const result = await callServer((_request, response) => {
      sendResponse(response, stream(Readable.from(['morceau 1, ', 'morceau 2']), 'text/plain', 201, { 'X-Source': 'flux' }));
    });

    expect(result.status).toBe(201);
    expect(result.headers.get('content-type')).toBe('text/plain');
    expect(result.headers.get('x-source')).toBe('flux');
    expect(result.body).toBe('morceau 1, morceau 2');
  });

  it('prépare une réponse en flux avec un statut 200 par défaut', () => {
    const body = Readable.from([]);

    expect(stream(body, 'image/png')).toEqual({ status: 200, format: 'stream', headers: { 'Content-Type': 'image/png' }, body });
  });

  it('coupe la réponse si le flux échoue en cours de lecture', async () => {
    const failing = new Readable({
      read() {
        this.push('début');
        this.destroy(new Error('lecture impossible'));
      },
    });

    await expect(
      callServer((_request, response) => {
        sendResponse(response, stream(failing, 'text/plain'));
      }),
    ).rejects.toThrow();
  });

  it('ferme un flux qui ne peut plus être envoyé', async () => {
    const afterEnd = Readable.from(['inutile']);
    const afterHeaders = Readable.from(['inutile']);

    const ended = await callServer((_request, response) => {
      response.end('déjà envoyée');
      sendResponse(response, stream(afterEnd, 'text/plain'));
    });
    const started = await callServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/plain' });
      response.write('flux manuel');
      sendResponse(response, stream(afterHeaders, 'text/plain'));
    });

    expect(ended.body).toBe('déjà envoyée');
    expect(started.body).toBe('flux manuel');
    expect(afterEnd.destroyed).toBe(true);
    expect(afterHeaders.destroyed).toBe(true);
  });

  it('termine sans réécrire les en-têtes une réponse dont les en-têtes sont déjà partis', async () => {
    const result = await callServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/plain' });
      response.write('flux');
      sendResponse(response, text('ignorée', 500));
    });

    expect(result.status).toBe(200);
    expect(result.body).toBe('flux');
  });
});
