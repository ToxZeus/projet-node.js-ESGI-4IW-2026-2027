import { randomBytes } from 'node:crypto';
import { createServer, get as httpGet, ServerResponse } from 'node:http';
import type { Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createContext } from '../../src/http/context.ts';
import { HttpError } from '../../src/http/errors.ts';
import { json } from '../../src/http/response.ts';
import type { WebSocketClient, WebSocketUpgradePayload } from '../../src/http/websocket.ts';
import {
  acceptWebSocket,
  closeWebSockets,
  computeAcceptKey,
  createWebSocketRooms,
  encodeCloseFrame,
  encodeFrame,
  isWebSocketResponse,
  validateUpgradeRequest,
  websocket,
} from '../../src/http/websocket.ts';
import { bareRequest } from '../helpers/fake-request.ts';

let server: Server | null = null;

const maskFrame = (opcode: number, payload: Buffer, fin: boolean = true, masked: boolean = true): Buffer => {
  const firstByte = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
  const length = payload.length;
  const maskBit = masked ? 0x80 : 0x00;

  let header: Buffer;
  if (length < 126) {
    header = Buffer.alloc(2);
    header[0] = firstByte;
    header[1] = maskBit | length;
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = firstByte;
    header[1] = maskBit | 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = firstByte;
    header[1] = maskBit | 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }

  if (!masked) {
    return Buffer.concat([header, payload]);
  }

  const mask = randomBytes(4);
  const maskedPayload = Buffer.alloc(length);
  for (let i = 0; i < length; i++) {
    maskedPayload[i] = payload[i] ^ mask[i % 4];
  }
  return Buffer.concat([header, mask, maskedPayload]);
};

const readServerFrames = (socket: Duplex): { frames: () => Array<{ opcode: number; payload: Buffer }>; waitFor: (count: number) => Promise<void> } => {
  let buf = Buffer.alloc(0);
  const parsed: Array<{ opcode: number; payload: Buffer }> = [];
  const waiters: Array<() => void> = [];

  socket.on('data', (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      let length = buf[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buf.length < 4) break;
        length = buf.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buf.length < 10) break;
        length = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      if (buf.length < offset + length) break;
      parsed.push({ opcode, payload: buf.subarray(offset, offset + length) });
      buf = buf.subarray(offset + length);
    }
    for (const notify of waiters.splice(0)) {
      notify();
    }
  });

  return {
    frames: () => parsed,
    waitFor: (count: number) =>
      new Promise((resolve) => {
        const check = (): void => {
          if (parsed.length >= count) {
            resolve();
          } else {
            waiters.push(check);
          }
        };
        check();
      }),
  };
};

const connectWs = async (
  setup: (client: WebSocketClient) => void,
  options?: { maxPayloadBytes?: number },
): Promise<{ socket: Duplex; reader: ReturnType<typeof readServerFrames>; clientRef: { current: WebSocketClient } }> => {
  const clientRef = {} as { current: WebSocketClient };
  server = createServer();
  server.on('upgrade', (request, socket, head) => {
    const res = websocket((client) => {
      clientRef.current = client;
      setup(client);
    }, options);
    const ctx = createContext(request, new ServerResponse(request));
    clientRef.current = acceptWebSocket(request, socket, head, ctx, res.body as WebSocketUpgradePayload);
  });

  await new Promise<void>((resolve) => {
    server?.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = address !== null && typeof address === 'object' ? address.port : 0;

  return new Promise((resolve, reject) => {
    const req = httpGet(`http://127.0.0.1:${port}/`, {
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version': '13',
      },
    });
    req.once('error', reject);
    req.once('upgrade', (_res, socket, head) => {
      const reader = readServerFrames(socket);
      if (head.length > 0) {
        socket.emit('data', head);
      }
      resolve({ socket, reader, clientRef });
    });
  });
};

afterEach(async () => {
  closeWebSockets();
  const current = server;
  server = null;
  if (current !== null) {
    current.closeAllConnections();
    await new Promise<void>((resolve) => {
      current.close(() => resolve());
    });
  }
});

describe('websocket', () => {
  it('construit une réponse 101 websocket et détecte son format', () => {
    const wsRes = websocket(() => {});
    expect(wsRes.status).toBe(101);
    expect(isWebSocketResponse(wsRes)).toBe(true);
    expect(isWebSocketResponse(json({ ok: true }))).toBe(false);
  });

  it('calcule la clé Sec-WebSocket-Accept selon la RFC 6455', () => {
    expect(computeAcceptKey('dGhlIHNhbXBsZSBub25jZQ==')).toBe('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  });

  it('valide les en-têtes de poignée de main', () => {
    const request = bareRequest();
    expect(() => validateUpgradeRequest(request)).toThrow(HttpError);

    request.headers.upgrade = 'websocket';
    expect(() => validateUpgradeRequest(request)).toThrow('Sec-WebSocket-Key');

    request.headers['sec-websocket-key'] = '   ';
    expect(() => validateUpgradeRequest(request)).toThrow('Sec-WebSocket-Key');

    request.headers['sec-websocket-key'] = 'abc==';
    request.headers['sec-websocket-version'] = '8';
    expect(() => validateUpgradeRequest(request)).toThrow('Version WebSocket');

    request.headers['sec-websocket-version'] = '13';
    expect(validateUpgradeRequest(request)).toBe('abc==');
  });

  it('encode les trames courtes, moyennes (126) et longues (127)', () => {
    const short = encodeFrame(0x1, Buffer.from('hi'));
    expect(short[1]).toBe(2);

    const medium = encodeFrame(0x1, Buffer.alloc(200, 65));
    expect(medium[1]).toBe(126);
    expect(medium.readUInt16BE(2)).toBe(200);

    const large = encodeFrame(0x1, Buffer.alloc(70000, 66));
    expect(large[1]).toBe(127);
    expect(Number(large.readBigUInt64BE(2))).toBe(70000);

    const closeFrame = encodeCloseFrame(1000, 'bye');
    expect(closeFrame.readUInt16BE(2)).toBe(1000);
    expect(closeFrame.subarray(4).toString('utf8')).toBe('bye');
  });

  it('échange des messages texte, JSON, ping/pong et ferme proprement', async () => {
    const received: string[] = [];
    const closedEvents: Array<{ code: number; reason: string }> = [];

    const { socket, reader, clientRef } = await connectWs((client) => {
      client.onMessage((data) => {
        received.push(data);
        if (data === 'ping-me') {
          client.ping(Buffer.from('hb'));
        } else {
          client.send({ echo: data });
        }
      });
      client.onClose((code, reason) => {
        closedEvents.push({ code, reason });
      });
    });

    // Envoi fragmenté en 3 morceaux + tronqué en deux morceaux TCP
    const frag1 = maskFrame(0x1, Buffer.from('bon'), false);
    const frag2 = maskFrame(0x0, Buffer.from('jo'), false);
    const frag3 = maskFrame(0x0, Buffer.from('ur'), true);
    socket.write(frag1.subarray(0, 3));
    socket.write(Buffer.concat([frag1.subarray(3), frag2, frag3]));

    await reader.waitFor(1);
    expect(received).toEqual(['bonjour']);
    expect(JSON.parse(reader.frames()[0].payload.toString('utf8'))).toEqual({ echo: 'bonjour' });

    // Ping client -> Pong serveur, puis Pong client (ignoré)
    socket.write(maskFrame(0x9, Buffer.from('hi')));
    socket.write(maskFrame(0xa, Buffer.from('ignored')));
    await reader.waitFor(2);
    expect(reader.frames()[1].opcode).toBe(0xa);
    expect(reader.frames()[1].payload.toString('utf8')).toBe('hi');

    // Ping serveur
    socket.write(maskFrame(0x1, Buffer.from('ping-me')));
    await reader.waitFor(3);
    expect(reader.frames()[2].opcode).toBe(0x9);

    // Message de taille moyenne (126)
    const mediumText = 'a'.repeat(200);
    const mediumFrame = maskFrame(0x1, Buffer.from(mediumText));
    socket.write(mediumFrame.subarray(0, 3));
    socket.write(mediumFrame.subarray(3));
    await reader.waitFor(4);
    expect(JSON.parse(reader.frames()[3].payload.toString('utf8'))).toEqual({ echo: mediumText });

    // Fermeture par le client avec code et raison
    const closePayload = Buffer.alloc(4);
    closePayload.writeUInt16BE(1000, 0);
    closePayload.write('ok', 2);
    socket.write(maskFrame(0x8, closePayload));

    await reader.waitFor(5);
    expect(reader.frames()[4].opcode).toBe(0x8);
    expect(closedEvents).toEqual([{ code: 1000, reason: 'ok' }]);
    expect(clientRef.current.closed).toBe(true);

    // Appels après fermeture sans effet
    clientRef.current.send('ignored');
    clientRef.current.close();
  });

  it('gère les trames reçues dès head dans l’événement upgrade', async () => {
    const received: string[] = [];
    server = createServer();
    server.on('upgrade', (request, socket, head) => {
      const res = websocket((client) => {
        client.onMessage((d) => received.push(d));
      });
      const ctx = createContext(request, new ServerResponse(request));
      acceptWebSocket(request, socket, head, ctx, res.body as WebSocketUpgradePayload);
    });

    await new Promise<void>((resolve) => {
      server?.listen(0, '127.0.0.1', resolve);
    });
    const port = (server.address() as { port: number }).port;

    const net = await import('node:net');
    await new Promise<void>((resolve) => {
      const tcp = net.connect(port, '127.0.0.1', () => {
        const handshake = [
          'GET / HTTP/1.1',
          'Host: localhost',
          'Upgrade: websocket',
          'Connection: Upgrade',
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
          'Sec-WebSocket-Version: 13',
          '',
          '',
        ].join('\r\n');
        tcp.write(Buffer.concat([Buffer.from(handshake), maskFrame(0x1, Buffer.from('early'))]));
      });
      tcp.on('data', () => {
        if (received.includes('early')) {
          tcp.destroy();
          resolve();
        }
      });
    });

    expect(received).toEqual(['early']);
  });

  it('coupe la connexion d’un client qui ne la referme pas après la trame close', async () => {
    const serverSocket: { current: Duplex | null } = { current: null };
    server = createServer();
    server.on('upgrade', (request, socket, head) => {
      serverSocket.current = socket;
      const res = websocket(
        (client) => {
          client.close(1000, 'Fin');
        },
        { closeTimeoutMs: 50 },
      );
      const ctx = createContext(request, new ServerResponse(request));
      acceptWebSocket(request, socket, head, ctx, res.body as WebSocketUpgradePayload);
    });

    await new Promise<void>((resolve) => {
      server?.listen(0, '127.0.0.1', resolve);
    });
    const port = (server.address() as { port: number }).port;

    // allowHalfOpen : le client reçoit la fermeture du serveur mais ne referme jamais sa moitié de connexion.
    const net = await import('node:net');
    const tcp = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true }, () => {
      tcp.write(
        [
          'GET / HTTP/1.1',
          'Host: localhost',
          'Upgrade: websocket',
          'Connection: Upgrade',
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
          'Sec-WebSocket-Version: 13',
          '',
          '',
        ].join('\r\n'),
      );
    });
    tcp.on('data', () => {});
    tcp.on('error', () => {});

    await vi.waitFor(() => {
      expect(serverSocket.current?.destroyed).toBe(true);
    });
    tcp.destroy();
  });

  it('rejette les erreurs de protocole (non masquée, continuation, fragment incomplet, binaire, opcode inconnu, trop grand)', async () => {
    const cases: Array<{ name: string; frame: Buffer; expectedCode: number; maxPayloadBytes?: number }> = [
      { name: 'non masquée', frame: maskFrame(0x1, Buffer.from('x'), true, false), expectedCode: 1002 },
      { name: 'continuation inattendue', frame: maskFrame(0x0, Buffer.from('x')), expectedCode: 1002 },
      {
        name: 'fragmentation interrompue',
        frame: Buffer.concat([maskFrame(0x1, Buffer.from('a'), false), maskFrame(0x1, Buffer.from('b'), true)]),
        expectedCode: 1002,
      },
      { name: 'binaire non supporté', frame: maskFrame(0x2, Buffer.from('bin')), expectedCode: 1003 },
      { name: 'opcode inconnu', frame: maskFrame(0x3, Buffer.from('x')), expectedCode: 1002 },
      { name: 'trop volumineux', frame: maskFrame(0x1, Buffer.from('toolong')), expectedCode: 1009, maxPayloadBytes: 4 },
      {
        // Chaque morceau est sous la limite, mais pas le message entier.
        name: 'message fragmenté trop volumineux',
        frame: Buffer.concat([
          maskFrame(0x1, Buffer.from('abc'), false),
          maskFrame(0x0, Buffer.from('d'), false),
          maskFrame(0x0, Buffer.from('e'), false),
        ]),
        expectedCode: 1009,
        maxPayloadBytes: 4,
      },
      {
        name: 'trop volumineux 64-bit',
        frame: maskFrame(0x1, Buffer.alloc(70000, 65)),
        expectedCode: 1009,
        maxPayloadBytes: 1024,
      },
    ];

    for (const c of cases) {
      const closed: number[] = [];
      const { socket, reader } = await connectWs(
        (client) => {
          client.onClose((code) => closed.push(code));
        },
        c.maxPayloadBytes !== undefined ? { maxPayloadBytes: c.maxPayloadBytes } : undefined,
      );

      socket.write(c.frame);
      await reader.waitFor(1);
      expect(reader.frames()[0].opcode, c.name).toBe(0x8);
      expect(reader.frames()[0].payload.readUInt16BE(0), c.name).toBe(c.expectedCode);
      expect(closed[0], c.name).toBe(c.expectedCode);

      await new Promise<void>((resolve) => {
        server?.closeAllConnections();
        server?.close(() => resolve());
      });
      server = null;
    }
  });

  it('gère les trames 64-bit valides, close vide, erreur socket et closeWebSockets', async () => {
    const received: string[] = [];
    const { socket, reader } = await connectWs(
      (client) => {
        client.onMessage((d) => received.push(d));
      },
      { maxPayloadBytes: 100_000 },
    );

    // Trame 126 et 64-bit reçues en morceaux séparés (y compris en-tête incomplet)
    const med = maskFrame(0x1, Buffer.alloc(130, 65));
    socket.write(med.subarray(0, 2));
    await new Promise((r) => setTimeout(r, 10));
    socket.write(med.subarray(2));
    await new Promise((r) => setTimeout(r, 10));

    const big = maskFrame(0x1, Buffer.alloc(66000, 67));
    socket.write(big.subarray(0, 5));
    await new Promise((r) => setTimeout(r, 10));
    socket.write(big.subarray(5));
    await vi.waitFor(() => {
      expect(received.length).toBe(2);
    });
    expect(received[1]?.length).toBe(66000);

    // Fermeture globale
    closeWebSockets(1001, 'Arrêt');
    await reader.waitFor(1);
    expect(reader.frames()[0].payload.readUInt16BE(0)).toBe(1001);

    // Close frame vide et erreur socket
    const closed2: number[] = [];
    const conn2 = await connectWs((client) => {
      client.onClose((code) => closed2.push(code));
    });
    conn2.socket.write(maskFrame(0x8, Buffer.alloc(0)));
    await conn2.reader.waitFor(1);
    expect(closed2).toEqual([1000]);

    const closed3: number[] = [];
    const { PassThrough } = await import('node:stream');
    const fakeSocket = new PassThrough();
    const fakeReq = bareRequest();
    fakeReq.headers.upgrade = 'websocket';
    fakeReq.headers['sec-websocket-key'] = 'dGhlIHNhbXBsZSBub25jZQ==';
    const wsClient = acceptWebSocket(
      fakeReq,
      fakeSocket,
      Buffer.alloc(0),
      createContext(fakeReq, new ServerResponse(fakeReq)),
      {
        setup: (client) => {
          client.onClose((code) => closed3.push(code));
        },
        options: {},
      },
    );
    fakeSocket.emit('error', new Error('reset'));
    expect(wsClient.closed).toBe(true);
    expect(closed3.length).toBe(1);
  });
});

describe('createWebSocketRooms', () => {
  const fakeClient = (id: string): WebSocketClient & { sent: string[]; triggerClose: () => void } => {
    let closed = false;
    const closeListeners: Array<(code: number, reason: string) => void> = [];
    const sent: string[] = [];
    return {
      id,
      get closed() {
        return closed;
      },
      sent,
      send: (data) => sent.push(typeof data === 'string' ? data : JSON.stringify(data)),
      ping: () => {},
      close: () => {
        closed = true;
        for (const l of closeListeners) l(1000, '');
      },
      onMessage: () => {},
      onClose: (l) => closeListeners.push(l),
      triggerClose: () => {
        closed = true;
        for (const l of closeListeners) l(1000, '');
      },
    };
  };

  it('gère join, leave, leaveAll, broadcast, members et fermeture automatique', () => {
    const rooms = createWebSocketRooms<{ name: string }>();
    const c1 = fakeClient('1');
    const c2 = fakeClient('2');

    expect(rooms.members('empty')).toEqual([]);
    expect(rooms.size('empty')).toBe(0);
    rooms.broadcast('empty', 'noop');
    rooms.leave('empty', c1);
    rooms.leaveAll(c1);

    rooms.join('r1', c1, { name: 'Alice' });
    rooms.join('r1', c2, { name: 'Bob' });
    rooms.join('r2', c1, { name: 'Alice' });
    expect(rooms.size('r1')).toBe(2);
    expect(rooms.members('r1').map((m) => m.meta?.name)).toEqual(['Alice', 'Bob']);

    rooms.broadcast('r1', { msg: 'hello' }, c1);
    expect(c1.sent).toEqual([]);
    expect(c2.sent).toEqual(['{"msg":"hello"}']);

    rooms.broadcast('r1', 'raw');
    expect(c1.sent).toEqual(['raw']);

    // c1 quitte r1 mais reste dans r2
    rooms.leave('r1', c1);
    expect(rooms.size('r1')).toBe(1);
    expect(rooms.size('r2')).toBe(1);

    // c2 fermé n'est pas notifié lors d'un broadcast
    rooms.join('r1', c1, { name: 'Alice' });
    c2.triggerClose();
    rooms.broadcast('r1', 'after-close');
    expect(c1.sent.at(-1)).toBe('after-close');

    // Fermeture de c1 retire c1 de toutes ses rooms
    c1.triggerClose();
    expect(rooms.size('r1')).toBe(0);
    expect(rooms.size('r2')).toBe(0);
  });
});
