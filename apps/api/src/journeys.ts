import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context, Controller, DatabaseClient, Query, SelectQuery, SortDirection, TokenPayload } from '@projet/framework';
import {
  defaultValue,
  deleteFrom,
  enumOf,
  from,
  HttpError,
  insertInto,
  integer,
  json,
  object,
  optional,
  respond,
  Route,
  string,
  updateTable,
  upload,
  validate,
} from '@projet/framework';
import { canReadJourney, currentUserId, parseId, resolveOptionalUser } from './access.ts';
import { escapeHtml } from './comments.ts';
import { config, pagination, uploadFolders, visibilities } from './config.ts';
import type { Visibility } from './config.ts';
import { acceptForm, formatDate, pickFile, tagList } from './form.ts';
import { kernel } from './kernel.ts';
import { avatarUrl, coverUrl, photoUrl } from './media.ts';

const SORT_FIELDS = ['createdAt', 'stepsCount', 'commentsCount'] as const;
const SORT_ORDERS = ['asc', 'desc'] as const;
const NUMERIC_QUERY_KEYS = ['authorId', 'limit', 'offset'] as const;

const listJourneysQuerySchema = object({
  authorId: optional(integer({ positive: true })),
  visibility: optional(enumOf(visibilities)),
  search: optional(string({ min: 1, max: 200 })),
  sort: defaultValue(enumOf(SORT_FIELDS), 'createdAt'),
  order: defaultValue(enumOf(SORT_ORDERS), 'desc'),
  limit: defaultValue(integer({ min: 1 }), pagination.defaultLimit),
  offset: defaultValue(integer({ min: 0 }), 0),
});

interface JourneyBaseRow {
  id: string;
  title: string;
  summary: string;
  created_at: Date | string;
}

interface JourneyV1Row extends JourneyBaseRow {
  steps_count: string;
}

interface JourneyV2BaseRow extends JourneyBaseRow {
  author_id: string;
  display_name: string;
  avatar_path: string | null;
  cover_path: string | null;
  updated_at: Date | string;
}

interface JourneyV2Row extends JourneyV2BaseRow {
  steps_count: string;
}

interface StepCountRow {
  journey_id: string;
  steps_count: string;
}

interface JourneyTagRow {
  journey_id: string;
  name: string;
}

interface JourneyDetailRow {
  id: string;
  author_id: string;
  title: string;
  summary: string;
  cover_path: string | null;
  visibility: Visibility;
  created_at: Date | string;
  updated_at: Date | string;
  display_name: string;
  avatar_path: string | null;
}

interface StepRow {
  id: string;
  title: string;
  description: string;
  photo_path: string | null;
  position: number;
  step_date: Date | string;
  created_at: Date | string;
}

interface JourneyV2DetailRow extends JourneyDetailRow {
  step_id: string | null;
  step_title: string | null;
  step_description: string | null;
  step_photo_path: string | null;
  step_position: number | null;
  step_date: Date | string | null;
  step_created_at: Date | string | null;
  comment_id: string | null;
  comment_author_id: string | null;
  comment_content: string | null;
  comment_created_at: Date | string | null;
  comment_deleted_at: Date | string | null;
}

interface JourneyFilters {
  authorId?: number;
  visibility?: Visibility;
  searchTerm?: string;
}

interface ParsedListRequest {
  filters: JourneyFilters | null;
  sort: (typeof SORT_FIELDS)[number];
  direction: SortDirection;
  limit: number;
  offset: number;
}

const coerceNumericQueryParams = (query: Query): Record<string, unknown> => {
  const result: Record<string, unknown> = { ...query };
  for (const key of NUMERIC_QUERY_KEYS) {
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

const resolveFilters = (
  user: TokenPayload | null,
  authorId: number | undefined,
  requestedVisibility: Visibility | undefined,
  search: string | undefined,
): JourneyFilters | null => {
  const trimmedSearch = search?.trim();
  const searchTerm = trimmedSearch !== undefined && trimmedSearch.length > 0 ? trimmedSearch : undefined;

  if (user === null) {
    if (requestedVisibility === 'private') {
      return null;
    }
    return { authorId, visibility: 'public', searchTerm };
  }

  if (user.role === 'admin') {
    return { authorId, visibility: requestedVisibility, searchTerm };
  }

  if (requestedVisibility === 'private') {
    if (authorId !== undefined && authorId !== user.userId) {
      return null;
    }
    return { authorId: user.userId, visibility: 'private', searchTerm };
  }

  if (requestedVisibility === 'public') {
    return { authorId, visibility: 'public', searchTerm };
  }

  // Sans filtre de visibilité explicite : un utilisateur qui liste ses propres carnets voit publics et privés.
  if (authorId === user.userId) {
    return { authorId, searchTerm };
  }

  return { authorId, visibility: 'public', searchTerm };
};

const parseListRequest = (ctx: Context): ParsedListRequest => {
  const user = resolveOptionalUser(ctx);
  const query = validate(listJourneysQuerySchema, coerceNumericQueryParams(ctx.query));
  return {
    filters: resolveFilters(user, query.authorId, query.visibility, query.search),
    sort: query.sort,
    direction: query.order === 'asc' ? 'ASC' : 'DESC',
    limit: Math.min(query.limit, pagination.maxLimit),
    offset: query.offset,
  };
};

const applyJourneyFilters = <T>(qb: SelectQuery<T>, filters: JourneyFilters): SelectQuery<T> => {
  if (filters.authorId !== undefined) {
    qb.where('journeys.author_id', '=', filters.authorId);
  }
  if (filters.visibility !== undefined) {
    qb.where('journeys.visibility', '=', filters.visibility);
  }
  if (filters.searchTerm !== undefined) {
    const escaped = filters.searchTerm.replace(/[\\%_]/g, '\\$&');
    qb.where('journeys.search_text', 'ILIKE', `%${escaped}%`);
  }
  return qb;
};

const countMatchingJourneys = async (filters: JourneyFilters): Promise<number> => {
  const countRow = await applyJourneyFilters(
    from<{ total: string }>('journeys').aggregate('COUNT', 'journeys.id', 'total'),
    filters,
  ).first(kernel.db);
  return countRow === null ? 0 : Number(countRow.total);
};

const fetchStepCountsByJourneyIds = async (ids: number[]): Promise<Map<number, number>> => {
  const stepCounts = await from<StepCountRow>('steps')
    .select('journey_id')
    .aggregate('COUNT', 'id', 'steps_count')
    .whereIn('journey_id', ids)
    .groupBy('journey_id')
    .execute(kernel.db);

  const map = new Map<number, number>();
  for (const entry of stepCounts) {
    map.set(Number(entry.journey_id), Number(entry.steps_count));
  }
  return map;
};

const fetchTagsByJourneyIds = async (ids: number[]): Promise<Map<number, string[]>> => {
  const tagRows = await from<JourneyTagRow>('journey_tags')
    .select('journey_tags.journey_id', 'tags.name')
    .join('tags', 'tags.id', 'journey_tags.tag_id', 'INNER')
    .whereIn('journey_tags.journey_id', ids)
    .orderBy('tags.name', 'ASC', ['tags.name'])
    .execute(kernel.db);

  const map = new Map<number, string[]>();
  for (const entry of tagRows) {
    const journeyId = Number(entry.journey_id);
    const list = map.get(journeyId);
    if (list === undefined) {
      map.set(journeyId, [entry.name]);
    } else {
      list.push(entry.name);
    }
  }
  return map;
};

const toJourneyV1 = (row: JourneyBaseRow, stepsCount: number) => {
  return {
    id: Number(row.id),
    title: row.title,
    summary: row.summary,
    createdAt: row.created_at,
    stepsCount,
  };
};

const toJourneyV2 = (row: JourneyV2BaseRow, stepsCount: number, tags: string[]) => {
  return {
    ...toJourneyV1(row, stepsCount),
    updatedAt: row.updated_at,
    coverUrl: coverUrl(row.cover_path),
    author: {
      id: Number(row.author_id),
      displayName: row.display_name,
      avatarUrl: avatarUrl(row.avatar_path),
    },
    tags,
  };
};

export const listJourneysV1: Controller = async (ctx) => {
  const { filters, sort, direction, limit, offset } = parseListRequest(ctx);
  if (filters === null) {
    return json({ data: [], total: 0, limit, offset });
  }

  const total = await countMatchingJourneys(filters);
  if (total === 0) {
    return json({ data: [], total: 0, limit, offset });
  }

  if (sort === 'commentsCount') {
    const rows = await applyJourneyFilters(
      from<JourneyBaseRow>('journeys')
        .select('journeys.id', 'journeys.title', 'journeys.summary', 'journeys.created_at')
        .aggregate('COUNT', 'comments.id', 'comments_count')
        .join('comments', 'comments.journey_id', 'journeys.id', 'LEFT', 'comments.deleted_at'),
      filters,
    )
      .groupBy('journeys.id')
      .orderBy('comments_count', direction, ['comments_count'])
      .limit(limit)
      .offset(offset)
      .execute(kernel.db);

    if (rows.length === 0) {
      return json({ data: [], total, limit, offset });
    }

    const stepCounts = await fetchStepCountsByJourneyIds(rows.map((row) => Number(row.id)));
    return json({
      data: rows.map((row) => toJourneyV1(row, stepCounts.get(Number(row.id)) ?? 0)),
      total,
      limit,
      offset,
    });
  }

  const sortColumn = sort === 'stepsCount' ? 'steps_count' : 'journeys.created_at';
  const rows = await applyJourneyFilters(
    from<JourneyV1Row>('journeys')
      .select('journeys.id', 'journeys.title', 'journeys.summary', 'journeys.created_at')
      .aggregate('COUNT', 'steps.id', 'steps_count')
      .join('steps', 'steps.journey_id', 'journeys.id', 'LEFT'),
    filters,
  )
    .groupBy('journeys.id')
    .orderBy(sortColumn, direction, ['journeys.created_at', 'steps_count'])
    .limit(limit)
    .offset(offset)
    .execute(kernel.db);

  return json({
    data: rows.map((row) => toJourneyV1(row, Number(row.steps_count))),
    total,
    limit,
    offset,
  });
};

export const listJourneysV2: Controller = async (ctx) => {
  const { filters, sort, direction, limit, offset } = parseListRequest(ctx);
  if (filters === null) {
    return json({ data: [], total: 0, limit, offset });
  }

  const total = await countMatchingJourneys(filters);
  if (total === 0) {
    return json({ data: [], total: 0, limit, offset });
  }

  // On sélectionne journeys.author_id (et non users.id) pour éviter toute collision avec journeys.id.
  const v2Columns = [
    'journeys.id',
    'journeys.title',
    'journeys.summary',
    'journeys.cover_path',
    'journeys.created_at',
    'journeys.updated_at',
    'journeys.author_id',
    'users.display_name',
    'users.avatar_path',
  ] as const;

  if (sort === 'commentsCount') {
    const rows = await applyJourneyFilters(
      from<JourneyV2BaseRow>('journeys')
        .select(...v2Columns)
        .aggregate('COUNT', 'comments.id', 'comments_count')
        .join('users', 'users.id', 'journeys.author_id', 'INNER')
        .join('comments', 'comments.journey_id', 'journeys.id', 'LEFT', 'comments.deleted_at'),
      filters,
    )
      .groupBy('journeys.id', 'users.id')
      .orderBy('comments_count', direction, ['comments_count'])
      .limit(limit)
      .offset(offset)
      .execute(kernel.db);

    if (rows.length === 0) {
      return json({ data: [], total, limit, offset });
    }

    const ids = rows.map((row) => Number(row.id));
    const [stepCounts, tagsByJourneyId] = await Promise.all([
      fetchStepCountsByJourneyIds(ids),
      fetchTagsByJourneyIds(ids),
    ]);

    return json({
      data: rows.map((row) =>
        toJourneyV2(row, stepCounts.get(Number(row.id)) ?? 0, tagsByJourneyId.get(Number(row.id)) ?? []),
      ),
      total,
      limit,
      offset,
    });
  }

  const sortColumn = sort === 'stepsCount' ? 'steps_count' : 'journeys.created_at';
  const rows = await applyJourneyFilters(
    from<JourneyV2Row>('journeys')
      .select(...v2Columns)
      .aggregate('COUNT', 'steps.id', 'steps_count')
      .join('users', 'users.id', 'journeys.author_id', 'INNER')
      .join('steps', 'steps.journey_id', 'journeys.id', 'LEFT'),
    filters,
  )
    .groupBy('journeys.id', 'users.id')
    .orderBy(sortColumn, direction, ['journeys.created_at', 'steps_count'])
    .limit(limit)
    .offset(offset)
    .execute(kernel.db);

  if (rows.length === 0) {
    return json({ data: [], total, limit, offset });
  }

  const tagsByJourneyId = await fetchTagsByJourneyIds(rows.map((row) => Number(row.id)));
  return json({
    data: rows.map((row) => toJourneyV2(row, Number(row.steps_count), tagsByJourneyId.get(Number(row.id)) ?? [])),
    total,
    limit,
    offset,
  });
};

export const parseJourneyId = (raw: string | undefined): number => {
  return parseId(raw, 'Carnet introuvable');
};

const toAuthor = (row: JourneyDetailRow) => {
  return {
    id: Number(row.author_id),
    displayName: row.display_name,
    avatarUrl: avatarUrl(row.avatar_path),
  };
};

const toJourneyDetailBase = (row: JourneyDetailRow) => {
  return {
    id: Number(row.id),
    title: row.title,
    summary: row.summary,
    visibility: row.visibility,
    coverUrl: coverUrl(row.cover_path),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    author: toAuthor(row),
  };
};

const findJourneyRow = (client: DatabaseClient, journeyId: number): Promise<JourneyDetailRow | null> => {
  return from<JourneyDetailRow>('journeys')
    .select(
      'journeys.id',
      'journeys.author_id',
      'journeys.title',
      'journeys.summary',
      'journeys.cover_path',
      'journeys.visibility',
      'journeys.created_at',
      'journeys.updated_at',
      'users.display_name',
      'users.avatar_path',
    )
    .join('users', 'users.id', 'journeys.author_id', 'INNER')
    .where('journeys.id', '=', journeyId)
    .first(client);
};

export const showJourneyV1: Controller = async (ctx) => {
  const user = resolveOptionalUser(ctx);
  const journeyId = parseJourneyId(ctx.params.id);

  const journey = await findJourneyRow(kernel.db, journeyId);
  if (journey === null || !canReadJourney(user, Number(journey.author_id), journey.visibility)) {
    throw new HttpError(404, 'NOT_FOUND', 'Carnet introuvable');
  }

  const [steps, commentCountRow] = await Promise.all([
    from<StepRow>('steps')
      .select('id', 'title', 'description', 'photo_path', 'position', 'step_date', 'created_at')
      .where('journey_id', '=', journeyId)
      .orderBy('position', 'ASC', ['position'])
      .execute(kernel.db),
    from<{ total: string }>('comments')
      .aggregate('COUNT', 'id', 'total')
      .where('journey_id', '=', journeyId)
      .whereNull('deleted_at')
      .first(kernel.db),
  ]);

  return json({
    ...toJourneyDetailBase(journey),
    steps: steps.map((step) => ({
      id: Number(step.id),
      title: step.title,
      description: step.description,
      photoUrl: photoUrl(step.photo_path),
      position: step.position,
      stepDate: formatDate(step.step_date),
      createdAt: step.created_at,
    })),
    commentsCount: commentCountRow === null ? 0 : Number(commentCountRow.total),
  });
};

export const showJourneyV2: Controller = async (ctx) => {
  const user = resolveOptionalUser(ctx);
  const journeyId = parseJourneyId(ctx.params.id);

  // Un seul aller-retour vers la base grâce aux jointures et alias explicites.
  const rows = await from<JourneyV2DetailRow>('journeys')
    .select(
      'journeys.id',
      'journeys.author_id',
      'journeys.title',
      'journeys.summary',
      'journeys.cover_path',
      'journeys.visibility',
      'journeys.created_at',
      'journeys.updated_at',
      'users.display_name',
      'users.avatar_path',
    )
    .selectAs('steps.id', 'step_id')
    .selectAs('steps.title', 'step_title')
    .selectAs('steps.description', 'step_description')
    .selectAs('steps.photo_path', 'step_photo_path')
    .selectAs('steps.position', 'step_position')
    .selectAs('steps.step_date', 'step_date')
    .selectAs('steps.created_at', 'step_created_at')
    .selectAs('comments.id', 'comment_id')
    .selectAs('comments.author_id', 'comment_author_id')
    .selectAs('comments.content', 'comment_content')
    .selectAs('comments.created_at', 'comment_created_at')
    .selectAs('comments.deleted_at', 'comment_deleted_at')
    .join('users', 'users.id', 'journeys.author_id', 'INNER')
    .join('steps', 'steps.journey_id', 'journeys.id', 'LEFT')
    .join('comments', 'comments.journey_id', 'journeys.id', 'LEFT')
    .where('journeys.id', '=', journeyId)
    .execute(kernel.db);

  if (rows.length === 0 || !canReadJourney(user, Number(rows[0].author_id), rows[0].visibility)) {
    throw new HttpError(404, 'NOT_FOUND', 'Carnet introuvable');
  }

  const stepsById = new Map<
    number,
    {
      id: number;
      title: string;
      description: string;
      photoUrl: string | null;
      position: number;
      stepDate: string;
      createdAt: Date | string;
    }
  >();

  const commentsById = new Map<
    number,
    {
      id: number;
      authorId: number;
      content: string;
      createdAt: Date | string;
    }
  >();

  for (const row of rows) {
    if (row.step_id !== null && row.step_title !== null && row.step_position !== null && row.step_date !== null && row.step_created_at !== null) {
      const stepId = Number(row.step_id);
      if (!stepsById.has(stepId)) {
        stepsById.set(stepId, {
          id: stepId,
          title: row.step_title,
          description: row.step_description ?? '',
          photoUrl: photoUrl(row.step_photo_path),
          position: row.step_position,
          stepDate: formatDate(row.step_date),
          createdAt: row.step_created_at,
        });
      }
    }

    if (
      row.comment_id !== null &&
      row.comment_deleted_at === null &&
      row.comment_author_id !== null &&
      row.comment_content !== null &&
      row.comment_created_at !== null
    ) {
      const commentId = Number(row.comment_id);
      if (!commentsById.has(commentId)) {
        commentsById.set(commentId, {
          id: commentId,
          authorId: Number(row.comment_author_id),
          content: escapeHtml(row.comment_content),
          createdAt: row.comment_created_at,
        });
      }
    }
  }

  const steps = [...stepsById.values()].sort((a, b) => a.position - b.position);
  const comments = [...commentsById.values()].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );

  return json({
    ...toJourneyDetailBase(rows[0]),
    steps,
    comments,
    commentsCount: comments.length,
  });
};

// --- Écriture (création, accès du propriétaire) ---

const coversDir = join(config.uploadDir, uploadFolders.covers);

export const TAG_LIMITS = { max: 10, maxLength: 30 } as const;

// L'auteur n'apparaît pas dans le schéma : il vient du jeton, un champ authorId envoyé par le client est ignoré.
const createJourneySchema = object({
  title: string({ min: 1, max: 200, pattern: /\S/ }),
  summary: defaultValue(string({ max: 2000 }), ''),
  visibility: defaultValue(enumOf(visibilities), 'private'),
  tags: defaultValue(tagList(TAG_LIMITS), []),
});

// Couverture : champ « cover » d'un formulaire multipart, facultatif. Sans image, le corps peut être du JSON.
export const coverUpload = acceptForm(
  upload({ dir: coversDir, maxBytes: config.uploadMaxBytes, allowedTypes: config.uploadAllowedTypes, maxFiles: 1 }),
);

// Crée les tags manquants (un tag créé en même temps par une autre requête est ignoré, pas en erreur),
// puis les rattache au carnet.
const attachTags = async (client: DatabaseClient, journeyId: number, tags: string[]): Promise<void> => {
  if (tags.length === 0) {
    return;
  }
  for (const name of tags) {
    await insertInto('tags', { name }).onConflictDoNothing('name').execute(client);
  }
  const rows = await from<{ id: string }>('tags').select('id').whereIn('name', tags).execute(client);
  for (const row of rows) {
    await insertInto('journey_tags', { journey_id: journeyId, tag_id: row.id }).execute(client);
  }
};

export const createJourney: Controller = async (ctx) => {
  const userId = currentUserId(ctx);
  const data = validate(createJourneySchema, ctx.body);
  const cover = pickFile(ctx.files, 'cover');

  // Une seule transaction : si l'enregistrement des tags échoue, le carnet n'est pas créé, et le middleware
  // d'upload supprime la couverture reçue.
  const journey = await kernel.db.transaction(async (client) => {
    const [created] = await insertInto<{ id: string }>('journeys', {
      author_id: userId,
      title: data.title.trim(),
      summary: data.summary.trim(),
      visibility: data.visibility,
      cover_path: cover?.filename ?? null,
    })
      .returning('id')
      .execute(client);
    const journeyId = Number(created.id);
    await attachTags(client, journeyId, data.tags);
    return findJourneyRow(client, journeyId);
  });

  if (journey === null) {
    throw new HttpError(500, 'INTERNAL_ERROR', 'Carnet créé mais introuvable');
  }

  const response = json(
    {
      ...toJourneyDetailBase(journey),
      tags: [...data.tags].sort(),
      steps: [],
      commentsCount: 0,
    },
    201,
  );
  response.headers.Location = Route.url('v1.journeys.show', { id: String(journey.id) });
  return response;
};

// À appeler au début d'une transaction qui modifie un carnet ou ses étapes. Vérifie que l'utilisateur en est
// l'auteur et verrouille la ligne du carnet jusqu'à la fin de la transaction : deux modifications simultanées
// des étapes d'un même carnet passent l'une après l'autre, sans se marcher dessus. updated_at est mis à jour.
// Un carnet qui n'est pas le sien donne le même 404 qu'un carnet inexistant : son existence n'est pas révélée.
const photosDir = join(config.uploadDir, uploadFolders.photos);

export const lockOwnedJourney = async (client: DatabaseClient, journeyId: number, userId: number): Promise<void> => {
  const rows = await updateTable('journeys', { updated_at: new Date() })
    .where('id', '=', journeyId)
    .where('author_id', '=', userId)
    .returning('id')
    .execute(client);
  if (rows.length === 0) {
    throw new HttpError(404, 'NOT_FOUND', 'Carnet introuvable');
  }
};

const patchJourneySchema = object({
  title: optional(string({ min: 1, max: 200, pattern: /\S/ })),
  summary: optional(string({ max: 2000 })),
  visibility: optional(enumOf(visibilities)),
  tags: optional(tagList(TAG_LIMITS)),
});

interface JourneyUpdateFields {
  title?: string;
  summary?: string;
  visibility?: Visibility;
  tags?: string[];
}

const applyJourneyUpdate = async (ctx: Context, fields: JourneyUpdateFields): Promise<ReturnType<typeof json>> => {
  const userId = currentUserId(ctx);
  const journeyId = parseJourneyId(ctx.params.id);
  const cover = pickFile(ctx.files, 'cover');

  const { journey, tags, previousCover } = await kernel.db.transaction(async (client) => {
    await lockOwnedJourney(client, journeyId, userId);

    const existing = await from<{ cover_path: string | null }>('journeys')
      .select('cover_path')
      .where('id', '=', journeyId)
      .first(client);

    const updates: Record<string, unknown> = {};
    if (fields.title !== undefined) {
      updates.title = fields.title.trim();
    }
    if (fields.summary !== undefined) {
      updates.summary = fields.summary.trim();
    }
    if (fields.visibility !== undefined) {
      updates.visibility = fields.visibility;
    }
    if (cover !== undefined) {
      updates.cover_path = cover.filename;
    }

    if (Object.keys(updates).length > 0) {
      await updateTable('journeys', updates).where('id', '=', journeyId).execute(client);
    }

    if (fields.tags !== undefined) {
      await deleteFrom('journey_tags').where('journey_id', '=', journeyId).execute(client);
      await attachTags(client, journeyId, fields.tags);
    }

    const updated = await findJourneyRow(client, journeyId);
    const tagRows = await from<{ name: string }>('journey_tags')
      .select('tags.name')
      .join('tags', 'tags.id', 'journey_tags.tag_id', 'INNER')
      .where('journey_tags.journey_id', '=', journeyId)
      .orderBy('tags.name', 'ASC', ['tags.name'])
      .execute(client);

    return {
      journey: updated,
      tags: tagRows.map((row) => row.name),
      previousCover: existing?.cover_path ?? null,
    };
  });

  if (journey === null) {
    throw new HttpError(404, 'NOT_FOUND', 'Carnet introuvable');
  }

  if (cover !== undefined && previousCover !== null && previousCover !== cover.filename) {
    await rm(join(coversDir, previousCover), { force: true });
  }

  return json({
    ...toJourneyDetailBase(journey),
    tags,
  });
};

export const replaceJourney: Controller = async (ctx) => {
  const data = validate(createJourneySchema, ctx.body);
  return applyJourneyUpdate(ctx, data);
};

export const updateJourney: Controller = async (ctx) => {
  const data = validate(patchJourneySchema, ctx.body);
  return applyJourneyUpdate(ctx, data);
};

export const deleteJourney: Controller = async (ctx) => {
  const userId = currentUserId(ctx);
  const journeyId = parseJourneyId(ctx.params.id);

  const { coverPath, photoPaths } = await kernel.db.transaction(async (client) => {
    await lockOwnedJourney(client, journeyId, userId);

    const existing = await from<{ cover_path: string | null }>('journeys')
      .select('cover_path')
      .where('id', '=', journeyId)
      .first(client);
    const stepRows = await from<{ photo_path: string | null }>('steps')
      .select('photo_path')
      .where('journey_id', '=', journeyId)
      .execute(client);

    await deleteFrom('journeys').where('id', '=', journeyId).where('author_id', '=', userId).execute(client);

    return {
      coverPath: existing?.cover_path ?? null,
      photoPaths: stepRows.map((row) => row.photo_path).filter((path): path is string => path !== null),
    };
  });

  if (coverPath !== null) {
    await rm(join(coversDir, coverPath), { force: true });
  }
  for (const photoPath of photoPaths) {
    await rm(join(photosDir, photoPath), { force: true });
  }

  return respond('', 204, 'text');
};
