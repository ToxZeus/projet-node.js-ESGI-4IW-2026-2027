import type { Config } from './config.ts';

const isPositiveInteger = (value: number): boolean => {
  return Number.isInteger(value) && value > 0;
};

export const validateConfig = (config: Config): void => {
  if (config.jwtSecret === '') {
    throw new Error('JWT_SECRET est obligatoire');
  }
  if (config.databaseUrl === '') {
    throw new Error('DATABASE_URL est obligatoire');
  }
  if (!isPositiveInteger(config.port) || config.port > 65535) {
    throw new Error('PORT doit être un nombre entier entre 1 et 65535');
  }
  if (!isPositiveInteger(config.jwtTtlSeconds)) {
    throw new Error('JWT_TTL_SECONDS doit être un nombre entier positif');
  }
  if (!Number.isInteger(config.bcryptCost) || config.bcryptCost < 4 || config.bcryptCost > 31) {
    throw new Error('BCRYPT_COST doit être un nombre entier entre 4 et 31');
  }
  if (!isPositiveInteger(config.uploadMaxBytes)) {
    throw new Error('UPLOAD_MAX_BYTES doit être un nombre entier positif');
  }
  if (!isPositiveInteger(config.rateLimitMax)) {
    throw new Error('RATE_LIMIT_MAX doit être un nombre entier positif');
  }
  if (!isPositiveInteger(config.rateLimitWindowMs)) {
    throw new Error('RATE_LIMIT_WINDOW_MS doit être un nombre entier positif');
  }
};
