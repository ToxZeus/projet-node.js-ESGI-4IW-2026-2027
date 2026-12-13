import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Context } from './context.ts';
import { HttpError } from './errors.ts';
import type { HttpResponse } from './response.ts';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_MAX_PAYLOAD_BYTES = 1024 * 1024; // 1 Mio
const DEFAULT_CLOSE_TIMEOUT_MS = 2000;

const OPCODE_CONTINUATION = 0x0;
const OPCODE_TEXT = 0x1;
const OPCODE_BINARY = 0x2;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;

export interface WebSocketClient {
  readonly id: string;
  readonly closed: boolean;
  send: (data: string | Record<string, unknown>) => void;
  ping: (payload?: Buffer) => void;
  close: (code?: number, reason?: string) => void;
  onMessage: (listener: (data: string) => void) => void;
  onClose: (listener: (code: number, reason: string) => void) => void;
}

export type WebSocketSetup = (client: WebSocketClient, ctx: Context) => void;

export interface WebSocketOptions {
  // Taille maximale d'un message, morceaux d'un message fragmenté compris.
  maxPayloadBytes?: number;
  // Délai laissé au client pour refermer la connexion après une trame close, avant de la couper.
  closeTimeoutMs?: number;
}

export interface WebSocketUpgradePayload {
  setup: WebSocketSetup;
  options: WebSocketOptions;
}

export interface WebSocketRooms<TMeta = unknown> {
  join: (room: string, client: WebSocketClient, meta?: TMeta) => void;
  leave: (room: string, client: WebSocketClient) => void;
  leaveAll: (client: WebSocketClient) => void;
  broadcast: (room: string, data: string | Record<string, unknown>, exclude?: WebSocketClient) => void;
  members: (room: string) => Array<{ client: WebSocketClient; meta: TMeta | undefined }>;
  size: (room: string) => number;
}

const openSockets = new Set<WebSocketClient>();
let nextClientId = 1;

// Termine une connexion mise à niveau (WebSocket, ou mise à niveau refusée). Le serveur HTTP ne suit plus
// ces connexions : si le client ne referme jamais la sienne (réseau coupé, client planté ou malveillant),
// elle est coupée après le délai, sinon l'arrêt du serveur l'attendrait sans fin.
export const endSocket = (socket: Duplex, timeoutMs: number = DEFAULT_CLOSE_TIMEOUT_MS): void => {
  socket.end();
  const timer = setTimeout(() => {
    socket.destroy();
  }, timeoutMs);
  timer.unref();
  socket.once('close', () => {
    clearTimeout(timer);
  });
};

export const websocket = (setup: WebSocketSetup, options: WebSocketOptions = {}): HttpResponse => {
  return {
    status: 101,
    format: 'websocket',
    headers: {},
    body: { setup, options } satisfies WebSocketUpgradePayload,
  };
};

export const isWebSocketResponse = (response: HttpResponse): boolean => {
  return response.format === 'websocket';
};

export const computeAcceptKey = (key: string): string => {
  return createHash('sha1')
    .update(key + WS_GUID)
    .digest('base64');
};

export const validateUpgradeRequest = (request: IncomingMessage): string => {
  const upgrade = request.headers.upgrade;
  if (typeof upgrade !== 'string' || upgrade.toLowerCase() !== 'websocket') {
    throw new HttpError(400, 'BAD_REQUEST', 'En-tête Upgrade: websocket requis');
  }

  const key = request.headers['sec-websocket-key'];
  if (typeof key !== 'string' || key.trim() === '') {
    throw new HttpError(400, 'BAD_REQUEST', 'En-tête Sec-WebSocket-Key requis');
  }

  const version = request.headers['sec-websocket-version'];
  if (version !== undefined && version !== '13') {
    throw new HttpError(400, 'BAD_REQUEST', 'Version WebSocket non supportée');
  }

  return key;
};

export const encodeFrame = (opcode: number, payload: Buffer = Buffer.alloc(0)): Buffer => {
  const firstByte = 0x80 | (opcode & 0x0f);
  const length = payload.length;

  let header: Buffer;
  if (length < 126) {
    header = Buffer.alloc(2);
    header[0] = firstByte;
    header[1] = length;
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = firstByte;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = firstByte;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }

  return Buffer.concat([header, payload]);
};

export const encodeCloseFrame = (code: number = 1000, reason: string = ''): Buffer => {
  const reasonBytes = Buffer.from(reason, 'utf8');
  const payload = Buffer.alloc(2 + reasonBytes.length);
  payload.writeUInt16BE(code, 0);
  reasonBytes.copy(payload, 2);
  return encodeFrame(OPCODE_CLOSE, payload);
};

interface DecodedFrame {
  fin: boolean;
  opcode: number;
  masked: boolean;
  payload: Buffer;
  bytesRead: number;
}

const decodeNextFrame = (buffer: Buffer, maxPayloadBytes: number): DecodedFrame | 'incomplete' | 'too_big' => {
  if (buffer.length < 2) {
    return 'incomplete';
  }

  const b0 = buffer[0];
  const b1 = buffer[1];
  const fin = (b0 & 0x80) !== 0;
  const opcode = b0 & 0x0f;
  const masked = (b1 & 0x80) !== 0;
  let length = b1 & 0x7f;
  let offset = 2;

  if (length === 126) {
    if (buffer.length < 4) {
      return 'incomplete';
    }
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buffer.length < 10) {
      return 'incomplete';
    }
    const bigLength = buffer.readBigUInt64BE(2);
    if (bigLength > BigInt(maxPayloadBytes)) {
      return 'too_big';
    }
    length = Number(bigLength);
    offset = 10;
  }

  if (length > maxPayloadBytes) {
    return 'too_big';
  }

  const maskLength = masked ? 4 : 0;
  if (buffer.length < offset + maskLength + length) {
    return 'incomplete';
  }

  const payload = Buffer.alloc(length);
  if (masked) {
    const mask = buffer.subarray(offset, offset + 4);
    const dataOffset = offset + 4;
    for (let i = 0; i < length; i++) {
      payload[i] = buffer[dataOffset + i] ^ mask[i % 4];
    }
  } else {
    buffer.copy(payload, 0, offset, offset + length);
  }

  return {
    fin,
    opcode,
    masked,
    payload,
    bytesRead: offset + maskLength + length,
  };
};

export const acceptWebSocket = (
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  ctx: Context,
  payload: WebSocketUpgradePayload,
): WebSocketClient => {
  const key = validateUpgradeRequest(request);
  const accept = computeAcceptKey(key);
  const maxPayloadBytes = payload.options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  const closeTimeoutMs = payload.options.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS;

  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '',
      '',
    ].join('\r\n'),
  );

  let closed = false;
  let closeCode = 1005;
  let closeReason = '';
  let buffer: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
  let fragments: Buffer[] = [];
  let fragmentedOpcode: number | null = null;
  let fragmentedBytes = 0;

  const messageListeners = new Set<(data: string) => void>();
  const closeListeners = new Set<(code: number, reason: string) => void>();

  const emitClose = (): void => {
    if (closed) {
      return;
    }
    closed = true;
    openSockets.delete(client);
    for (const listener of closeListeners) {
      listener(closeCode, closeReason);
    }
  };

  const writeRaw = (chunk: Buffer): void => {
    if (!closed && socket.writable) {
      socket.write(chunk);
    }
  };

  const close = (code: number = 1000, reason: string = ''): void => {
    if (closed) {
      return;
    }
    closeCode = code;
    closeReason = reason;
    writeRaw(encodeCloseFrame(code, reason));
    endSocket(socket, closeTimeoutMs);
    emitClose();
  };

  const client: WebSocketClient = {
    id: `ws-${nextClientId++}`,
    get closed(): boolean {
      return closed;
    },
    send: (data) => {
      const text = typeof data === 'string' ? data : JSON.stringify(data);
      writeRaw(encodeFrame(OPCODE_TEXT, Buffer.from(text, 'utf8')));
    },
    ping: (pingPayload = Buffer.alloc(0)) => {
      writeRaw(encodeFrame(OPCODE_PING, pingPayload));
    },
    close,
    onMessage: (listener) => {
      messageListeners.add(listener);
    },
    onClose: (listener) => {
      closeListeners.add(listener);
    },
  };

  const handleCompleteMessage = (opcode: number, data: Buffer): void => {
    if (opcode === OPCODE_TEXT) {
      const text = data.toString('utf8');
      for (const listener of messageListeners) {
        listener(text);
      }
      return;
    }
    close(1003, 'Trames binaires non supportées');
  };

  const handleDataFrame = (frame: DecodedFrame): void => {
    if (frame.opcode === OPCODE_CONTINUATION) {
      if (fragmentedOpcode === null) {
        close(1002, 'Trame de continuation inattendue');
        return;
      }
      // La limite porte sur le message entier : sans ce total, un message envoyé en morceaux
      // (chacun sous la limite) s'accumulerait sans fin en mémoire.
      fragmentedBytes += frame.payload.length;
      if (fragmentedBytes > maxPayloadBytes) {
        close(1009, 'Message trop volumineux');
        return;
      }
      fragments.push(frame.payload);
      if (frame.fin) {
        const full = Buffer.concat(fragments);
        const opcode = fragmentedOpcode;
        fragments = [];
        fragmentedOpcode = null;
        handleCompleteMessage(opcode, full);
      }
      return;
    }

    if (fragmentedOpcode !== null) {
      close(1002, 'Message fragmenté incomplet');
      return;
    }

    if (!frame.fin) {
      fragmentedOpcode = frame.opcode;
      fragments = [frame.payload];
      fragmentedBytes = frame.payload.length;
      return;
    }

    handleCompleteMessage(frame.opcode, frame.payload);
  };

  const processBuffer = (): void => {
    while (!closed) {
      const decoded = decodeNextFrame(buffer, maxPayloadBytes);
      if (decoded === 'incomplete') {
        return;
      }
      if (decoded === 'too_big') {
        close(1009, 'Message trop volumineux');
        return;
      }

      buffer = buffer.subarray(decoded.bytesRead);

      if (!decoded.masked) {
        close(1002, 'Les trames clientes doivent être masquées');
        return;
      }

      if (decoded.opcode === OPCODE_PING) {
        writeRaw(encodeFrame(OPCODE_PONG, decoded.payload));
        continue;
      }

      if (decoded.opcode === OPCODE_PONG) {
        continue;
      }

      if (decoded.opcode === OPCODE_CLOSE) {
        const parsedCode = decoded.payload.length >= 2 ? decoded.payload.readUInt16BE(0) : 1000;
        const parsedReason = decoded.payload.length > 2 ? decoded.payload.subarray(2).toString('utf8') : '';
        close(parsedCode, parsedReason);
        return;
      }

      if (decoded.opcode === OPCODE_TEXT || decoded.opcode === OPCODE_BINARY || decoded.opcode === OPCODE_CONTINUATION) {
        handleDataFrame(decoded);
        continue;
      }

      close(1002, 'Opcode WebSocket inconnu');
      return;
    }
  };

  openSockets.add(client);

  socket.on('data', (chunk: Buffer) => {
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    processBuffer();
  });

  socket.once('close', () => {
    emitClose();
  });

  socket.once('error', () => {
    emitClose();
  });

  payload.setup(client, ctx);
  if (buffer.length > 0) {
    processBuffer();
  }

  return client;
};

export const closeWebSockets = (code: number = 1001, reason: string = 'Serveur en cours d’arrêt'): void => {
  for (const client of [...openSockets]) {
    client.close(code, reason);
  }
};

export const createWebSocketRooms = <TMeta = unknown>(): WebSocketRooms<TMeta> => {
  const rooms = new Map<string, Map<WebSocketClient, TMeta | undefined>>();
  const clientRooms = new Map<WebSocketClient, Set<string>>();
  const trackedClients = new WeakSet<WebSocketClient>();

  const leave = (room: string, client: WebSocketClient): void => {
    const members = rooms.get(room);
    if (members !== undefined) {
      members.delete(client);
      if (members.size === 0) {
        rooms.delete(room);
      }
    }
    const joined = clientRooms.get(client);
    if (joined !== undefined) {
      joined.delete(room);
      if (joined.size === 0) {
        clientRooms.delete(client);
      }
    }
  };

  const leaveAll = (client: WebSocketClient): void => {
    const joined = clientRooms.get(client);
    if (joined === undefined) {
      return;
    }
    for (const room of [...joined]) {
      leave(room, client);
    }
  };

  const join = (room: string, client: WebSocketClient, meta?: TMeta): void => {
    let members = rooms.get(room);
    if (members === undefined) {
      members = new Map();
      rooms.set(room, members);
    }
    members.set(client, meta);

    let joined = clientRooms.get(client);
    if (joined === undefined) {
      joined = new Set();
      clientRooms.set(client, joined);
    }
    joined.add(room);

    if (!trackedClients.has(client)) {
      trackedClients.add(client);
      client.onClose(() => {
        leaveAll(client);
      });
    }
  };

  const broadcast = (room: string, data: string | Record<string, unknown>, exclude?: WebSocketClient): void => {
    const members = rooms.get(room);
    if (members === undefined) {
      return;
    }
    const serialized = typeof data === 'string' ? data : JSON.stringify(data);
    for (const member of members.keys()) {
      if (member !== exclude && !member.closed) {
        member.send(serialized);
      }
    }
  };

  const members = (room: string): Array<{ client: WebSocketClient; meta: TMeta | undefined }> => {
    const entries = rooms.get(room);
    if (entries === undefined) {
      return [];
    }
    return [...entries.entries()].map(([client, meta]) => ({ client, meta }));
  };

  const size = (room: string): number => {
    return rooms.get(room)?.size ?? 0;
  };

  return { join, leave, leaveAll, broadcast, members, size };
};
