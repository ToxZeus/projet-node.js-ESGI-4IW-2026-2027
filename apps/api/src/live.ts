import type { Controller, TokenPayload } from '@projet/framework';
import { createWebSocketRooms, from, HttpError, verifyToken, websocket } from '@projet/framework';
import { canReadJourney, parseId, resolveOptionalUser } from './access.ts';
import type { Visibility } from './config.ts';
import { config } from './config.ts';
import { kernel } from './kernel.ts';

interface JourneyRow {
  author_id: string;
  visibility: Visibility;
}

interface UserRow {
  display_name: string;
}

interface ViewerMeta {
  userId: number | null;
  displayName: string;
}

const AUTH_TIMEOUT_MS = 5000;
const MAX_CHAT_LENGTH = 1000;

const rooms = createWebSocketRooms<ViewerMeta>();

const roomName = (journeyId: number): string => `journey:${journeyId}`;

const resolveDisplayName = async (userId: number): Promise<string> => {
  const user = await from<UserRow>('users').select('display_name').where('id', '=', userId).first(kernel.db);
  return user?.display_name ?? `Utilisateur #${userId}`;
};

const broadcastPresence = (journeyId: number): void => {
  const room = roomName(journeyId);
  const all = rooms.members(room);
  const viewers: Array<{ id: number; displayName: string }> = [];
  let guests = 0;

  for (const { meta } of all) {
    if (meta !== undefined && meta.userId !== null) {
      viewers.push({ id: meta.userId, displayName: meta.displayName });
    } else {
      guests++;
    }
  }

  rooms.broadcast(room, {
    type: 'presence',
    journeyId,
    count: all.length,
    guests,
    viewers,
  });
};

export const journeyLive: Controller = async (ctx) => {
  const headerUser = resolveOptionalUser(ctx);
  const journeyId = parseId(ctx.params.id, 'Carnet introuvable');
  const journey = await from<JourneyRow>('journeys')
    .select('author_id', 'visibility')
    .where('id', '=', journeyId)
    .first(kernel.db);

  if (journey === null) {
    throw new HttpError(404, 'NOT_FOUND', 'Carnet introuvable');
  }

  const authorId = Number(journey.author_id);
  if (headerUser !== null && !canReadJourney(headerUser, authorId, journey.visibility)) {
    throw new HttpError(404, 'NOT_FOUND', 'Carnet introuvable');
  }

  const initialDisplayName = headerUser !== null ? await resolveDisplayName(headerUser.userId) : null;

  return websocket((client) => {
    const room = roomName(journeyId);
    let sessionUser: { userId: number; displayName: string } | null =
      headerUser !== null && initialDisplayName !== null
        ? { userId: headerUser.userId, displayName: initialDisplayName }
        : null;
    let joined = false;
    let authTimer: NodeJS.Timeout | null = null;

    const enterRoom = (meta: ViewerMeta): void => {
      joined = true;
      rooms.join(room, client, meta);
      broadcastPresence(journeyId);
    };

    const clearAuthTimer = (): void => {
      if (authTimer !== null) {
        clearTimeout(authTimer);
        authTimer = null;
      }
    };

    if (sessionUser !== null) {
      enterRoom(sessionUser);
    } else if (journey.visibility === 'public') {
      enterRoom({ userId: null, displayName: 'Visiteur' });
    } else {
      authTimer = setTimeout(() => {
        client.send({ type: 'error', code: 'UNAUTHORIZED', message: 'Authentification requise' });
        client.close(1008, 'Authentification requise');
      }, AUTH_TIMEOUT_MS);
    }

    const handleAuth = async (token: unknown): Promise<void> => {
      if (typeof token !== 'string' || token === '') {
        client.send({ type: 'error', code: 'UNAUTHORIZED', message: 'Jeton absent' });
        if (!joined) {
          client.close(1008, 'Jeton absent');
        }
        return;
      }

      const payload: TokenPayload | null = verifyToken(token, config.jwtSecret);
      if (payload === null) {
        client.send({ type: 'error', code: 'UNAUTHORIZED', message: 'Jeton invalide ou expiré' });
        if (!joined) {
          client.close(1008, 'Jeton invalide ou expiré');
        }
        return;
      }

      if (!canReadJourney(payload, authorId, journey.visibility)) {
        client.send({ type: 'error', code: 'NOT_FOUND', message: 'Carnet introuvable' });
        if (!joined) {
          client.close(1008, 'Carnet introuvable');
        }
        return;
      }

      clearAuthTimer();
      const displayName = await resolveDisplayName(payload.userId);
      if (client.closed) {
        return;
      }

      sessionUser = { userId: payload.userId, displayName };
      client.send({ type: 'auth', status: 'ok', user: { id: payload.userId, displayName } });
      enterRoom(sessionUser);
    };

    client.onMessage((raw) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        client.send({ type: 'error', code: 'BAD_REQUEST', message: 'JSON invalide' });
        return;
      }

      if (typeof parsed !== 'object' || parsed === null) {
        client.send({ type: 'error', code: 'BAD_REQUEST', message: 'Message invalide' });
        return;
      }

      const message = parsed as Record<string, unknown>;
      if (message.type === 'auth') {
        void handleAuth(message.token);
        return;
      }

      if (message.type === 'chat') {
        if (sessionUser === null) {
          client.send({ type: 'error', code: 'UNAUTHORIZED', message: 'Authentification requise pour discuter' });
          return;
        }
        if (typeof message.text !== 'string') {
          client.send({ type: 'error', code: 'BAD_REQUEST', message: 'Texte du message requis' });
          return;
        }
        const trimmed = message.text.trim();
        if (trimmed.length === 0 || trimmed.length > MAX_CHAT_LENGTH) {
          client.send({
            type: 'error',
            code: 'BAD_REQUEST',
            message: `Le message doit contenir entre 1 et ${MAX_CHAT_LENGTH} caractères`,
          });
          return;
        }
        rooms.broadcast(room, {
          type: 'chat',
          journeyId,
          user: { id: sessionUser.userId, displayName: sessionUser.displayName },
          text: trimmed,
          sentAt: new Date().toISOString(),
        });
        return;
      }

      client.send({ type: 'error', code: 'BAD_REQUEST', message: 'Type de message inconnu' });
    });

    client.onClose(() => {
      clearAuthTimer();
      if (joined) {
        rooms.leave(room, client);
        broadcastPresence(journeyId);
      }
    });
  });
};
