import type { Context, Controller, Query, SelectQuery, SortDirection, TokenPayload } from '@projet/framework';
import {
  defaultValue,
  enumOf,
  from,
  HttpError,
  integer,
  json,
  object,
  optional,
  Route,
  string,
  validate,
  verifyToken,
} from '@projet/framework';
import { config, pagination, visibilities } from './config.ts';
import type { Visibility } from './config.ts';
import { kernel } from './kernel.ts';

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

// Authentification optionnelle pour les routes publiques : un visiteur anonyme ne voit que les carnets
// publics, tandis qu'un utilisateur connecté peut aussi filtrer ses propres carnets privés.
const resolveOptionalUser = (ctx: Context): TokenPayload | null => {
  const header = ctx.request.headers.authorization;
  if (header === undefined || header === '') {
    return null;
  }

  const [type, token] = header.split(' ');
  if (type !== 'Bearer' || token === undefined || token === '') {
    throw new HttpError(401, 'UNAUTHORIZED', 'Jeton invalide');
  }

  const user = verifyToken(token, config.jwtSecret);
  if (user === null) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Jeton invalide ou expiré');
  }

  return user;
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
    coverPath: row.cover_path,
    author: {
      id: Number(row.author_id),
      displayName: row.display_name,
      avatarUrl: row.avatar_path === null ? null : Route.url('v1.avatars.show', { path: row.avatar_path }),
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
        .join('comments', 'comments.journey_id', 'journeys.id', 'LEFT'),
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
        .join('comments', 'comments.journey_id', 'journeys.id', 'LEFT'),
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
