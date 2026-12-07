import type { Controller } from '@projet/framework';
import { defaultValue, enumOf, from, HttpError, integer, json, object, optional, updateTable, validate } from '@projet/framework';
import { currentUserId, parseId } from './access.ts';
import { pagination, roles } from './config.ts';
import type { Role } from './config.ts';
import { formInteger } from './form.ts';
import { kernel } from './kernel.ts';
import { avatarUrl } from './media.ts';

// Routes réservées au rôle admin (groupe /v1/admin) : sans jeton 401, avec un jeton de simple utilisateur 403.

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  role: Role;
  avatar_path: string | null;
  created_at: Date | string;
}

const USER_COLUMNS = ['id', 'email', 'display_name', 'role', 'avatar_path', 'created_at'] as const;

// Les paramètres d'URL sont du texte : « 20 » est converti en 20 avant la validation.
const listUsersQuerySchema = object({
  role: optional(enumOf(roles)),
  limit: defaultValue(formInteger(integer({ min: 1 })), pagination.defaultLimit),
  offset: defaultValue(formInteger(integer({ min: 0 })), 0),
});

const updateRoleSchema = object({
  role: enumOf(roles),
});

const toUser = (row: UserRow) => {
  return {
    id: Number(row.id),
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    avatarUrl: avatarUrl(row.avatar_path),
    createdAt: row.created_at,
  };
};

export const listUsers: Controller = async (ctx) => {
  const query = validate(listUsersQuerySchema, ctx.query);
  // Une taille trop grande est ramenée au maximum, pas rejetée.
  const limit = Math.min(query.limit, pagination.maxLimit);

  const count = from<{ total: string }>('users').aggregate('COUNT', 'id', 'total');
  const page = from<UserRow>('users')
    .select(...USER_COLUMNS)
    .orderBy('id', 'ASC', ['id'])
    .limit(limit)
    .offset(query.offset);
  if (query.role !== undefined) {
    count.where('role', '=', query.role);
    page.where('role', '=', query.role);
  }

  const [countRow, rows] = await Promise.all([count.first(kernel.db), page.execute(kernel.db)]);
  return json({ data: rows.map(toUser), total: Number(countRow?.total ?? 0), limit, offset: query.offset });
};

// Le nouveau rôle s'applique au prochain jeton de l'utilisateur : celui en cours garde l'ancien jusqu'à
// son expiration (l'API est sans état, il n'y a pas de liste de révocation).
export const updateUserRole: Controller = async (ctx) => {
  const adminId = currentUserId(ctx);
  const userId = parseId(ctx.params.id, 'Utilisateur introuvable');
  const data = validate(updateRoleSchema, ctx.body);

  // Un admin ne change pas son propre rôle : il ne peut pas retirer par erreur le dernier accès admin.
  if (userId === adminId) {
    throw new HttpError(409, 'CONFLICT', 'Impossible de modifier son propre rôle');
  }

  const rows = await updateTable<UserRow>('users', { role: data.role })
    .where('id', '=', userId)
    .returning(...USER_COLUMNS)
    .execute(kernel.db);
  if (rows.length === 0) {
    throw new HttpError(404, 'NOT_FOUND', 'Utilisateur introuvable');
  }
  return json(toUser(rows[0]));
};
