import type { Context, Controller, Query, TokenPayload } from '@projet/framework';
import {
  defaultValue,
  from,
  HttpError,
  insertInto,
  integer,
  json,
  object,
  respond,
  Route,
  string,
  updateTable,
  validate,
} from '@projet/framework';
import { canReadJourney, currentUserId, parseId, resolveOptionalUser } from './access.ts';
import { publishActivity } from './activity.ts';
import type { Visibility } from './config.ts';
import { pagination } from './config.ts';
import { kernel } from './kernel.ts';
import { avatarUrl } from './media.ts';

interface JourneyAccessRow {
  id: string;
  author_id: string;
  visibility: Visibility;
}

interface CommentRow {
  id: string;
  journey_id: string;
  author_id: string;
  content: string;
  created_at: Date | string;
  display_name: string;
  avatar_path: string | null;
}

interface InsertedCommentRow {
  id: string;
  journey_id: string;
  author_id: string;
  content: string;
  created_at: Date | string;
}

interface AuthorRow {
  display_name: string;
  avatar_path: string | null;
}

const listCommentsQuerySchema = object({
  limit: defaultValue(integer({ min: 1 }), pagination.defaultLimit),
  offset: defaultValue(integer({ min: 0 }), 0),
});

// L'auteur est toujours déduit du jeton, jamais du corps de la requête.
const createCommentSchema = object({
  content: string({ min: 1, max: 2000, pattern: /\S/ }),
});

export const escapeHtml = (value: string): string => {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
};

const coercePaginationQuery = (query: Query): Record<string, unknown> => {
  const result: Record<string, unknown> = { ...query };
  for (const key of ['limit', 'offset'] as const) {
    const raw = query[key];
    if (raw !== undefined && raw.trim() !== '') {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) {
        result[key] = parsed;
      }
    }
  }
  return result;
};

const requireReadableJourney = async (user: TokenPayload | null, journeyId: number): Promise<JourneyAccessRow> => {
  const journey = await from<JourneyAccessRow>('journeys')
    .select('id', 'author_id', 'visibility')
    .where('id', '=', journeyId)
    .first(kernel.db);

  if (journey === null || !canReadJourney(user, Number(journey.author_id), journey.visibility)) {
    throw new HttpError(404, 'NOT_FOUND', 'Carnet introuvable');
  }

  return journey;
};

const toComment = (row: CommentRow) => {
  return {
    id: Number(row.id),
    journeyId: Number(row.journey_id),
    authorId: Number(row.author_id),
    author: {
      id: Number(row.author_id),
      displayName: row.display_name,
      avatarUrl: avatarUrl(row.avatar_path),
    },
    content: escapeHtml(row.content),
    createdAt: row.created_at,
  };
};

export const listComments: Controller = async (ctx) => {
  const user = resolveOptionalUser(ctx);
  const journeyId = parseId(ctx.params.id, 'Carnet introuvable');
  await requireReadableJourney(user, journeyId);

  const query = validate(listCommentsQuerySchema, coercePaginationQuery(ctx.query));
  const limit = Math.min(query.limit, pagination.maxLimit);
  const offset = query.offset;

  const countRow = await from<{ total: string }>('comments')
    .aggregate('COUNT', 'id', 'total')
    .where('journey_id', '=', journeyId)
    .whereNull('deleted_at')
    .first(kernel.db);

  const total = countRow === null ? 0 : Number(countRow.total);
  if (total === 0) {
    return json({ data: [], total: 0, limit, offset });
  }

  const rows = await from<CommentRow>('comments')
    .select(
      'comments.id',
      'comments.journey_id',
      'comments.author_id',
      'comments.content',
      'comments.created_at',
      'users.display_name',
      'users.avatar_path',
    )
    .join('users', 'users.id', 'comments.author_id', 'INNER')
    .where('comments.journey_id', '=', journeyId)
    .whereNull('comments.deleted_at')
    .orderBy('comments.created_at', 'ASC', ['comments.created_at'])
    .limit(limit)
    .offset(offset)
    .execute(kernel.db);

  return json({
    data: rows.map(toComment),
    total,
    limit,
    offset,
  });
};

export const createComment: Controller = async (ctx) => {
  const userId = currentUserId(ctx);
  const journeyId = parseId(ctx.params.id, 'Carnet introuvable');
  await requireReadableJourney(ctx.user, journeyId);

  const data = validate(createCommentSchema, ctx.body);

  const [created] = await insertInto<InsertedCommentRow>('comments', {
    journey_id: journeyId,
    author_id: userId,
    content: data.content.trim(),
  })
    .returning('id', 'journey_id', 'author_id', 'content', 'created_at')
    .execute(kernel.db);

  const author = await from<AuthorRow>('users')
    .select('display_name', 'avatar_path')
    .where('id', '=', userId)
    .first(kernel.db);

  const response = json(
    toComment({
      ...created,
      display_name: author?.display_name ?? '',
      avatar_path: author?.avatar_path ?? null,
    }),
    201,
  );
  publishActivity(journeyId, { event: 'comment.created', data: response.body });
  response.headers.Location = Route.url('v1.comments.index', { id: String(journeyId) });
  return response;
};

export const deleteComment: Controller = async (ctx) => {
  const userId = currentUserId(ctx);
  const journeyId = parseId(ctx.params.id, 'Carnet introuvable');
  const commentId = parseId(ctx.params.commentId, 'Commentaire introuvable');

  const journey = await requireReadableJourney(ctx.user, journeyId);

  const comment = await from<{ id: string; author_id: string }>('comments')
    .select('id', 'author_id')
    .where('id', '=', commentId)
    .where('journey_id', '=', journeyId)
    .whereNull('deleted_at')
    .first(kernel.db);

  const canDelete =
    comment !== null &&
    (Number(comment.author_id) === userId || Number(journey.author_id) === userId || ctx.user?.role === 'admin');

  if (!canDelete) {
    throw new HttpError(404, 'NOT_FOUND', 'Commentaire introuvable');
  }

  await updateTable('comments', { deleted_at: new Date() })
    .where('id', '=', commentId)
    .whereNull('deleted_at')
    .execute(kernel.db);

  return respond('', 204, 'text');
};
