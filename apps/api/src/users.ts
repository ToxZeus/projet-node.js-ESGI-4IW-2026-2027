import type { Controller } from '@projet/framework';
import { comparePassword, from, hashPassword, HttpError, insertInto, json, object, optional, signToken, string, validate } from '@projet/framework';
import { config } from './config.ts';
import { kernel } from './kernel.ts';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  display_name: string;
  role: string;
}

const registerSchema = object({
  email: string({ max: 255, pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ }),
  password: string({ min: 8, max: 72 }),
  displayName: optional(string({ min: 1, max: 100 })),
});

const loginSchema = object({
  email: string({ min: 1, max: 255 }),
  password: string({ min: 1, max: 72 }),
});

const dummyHash = hashPassword('mot-de-passe-factice', config.bcryptCost);

export const register: Controller = async (ctx) => {
  const data = validate(registerSchema, ctx.body);
  const email = data.email.toLowerCase();
  const displayName = data.displayName ?? email.split('@')[0];
  const passwordHash = await hashPassword(data.password, config.bcryptCost);

  try {
    const rows = await insertInto<UserRow>('users', {
      email,
      password_hash: passwordHash,
      display_name: displayName,
    })
      .returning('id', 'email', 'display_name', 'role')
      .execute(kernel.db);

    const user = rows[0];
    return json({ id: Number(user.id), email: user.email, displayName: user.display_name, role: user.role }, 201);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '23505') {
      throw new HttpError(409, 'CONFLICT', 'Inscription impossible avec ces informations');
    }
    throw error;
  }
};

export const login: Controller = async (ctx) => {
  const data = validate(loginSchema, ctx.body);

  const user = await from<UserRow>('users')
    .select('id', 'password_hash', 'role')
    .where('email', '=', data.email.toLowerCase())
    .first(kernel.db);

  const hash = user === null ? await dummyHash : user.password_hash;
  const valid = await comparePassword(data.password, hash);
  if (user === null || !valid) {
    throw new HttpError(401, 'INVALID_CREDENTIALS', 'Courriel ou mot de passe incorrect');
  }

  const token = signToken({ userId: Number(user.id), role: user.role }, config.jwtSecret, config.jwtTtlSeconds);
  return json({ token, expiresIn: config.jwtTtlSeconds });
};
