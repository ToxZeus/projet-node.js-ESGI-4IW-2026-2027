import { describe, expect, it } from 'vitest';
import type { Config } from '../../src/config/config.ts';
import { validateConfig } from '../../src/config/validate-config.ts';

const validConfig: Config = {
  nodeEnv: 'test',
  host: '127.0.0.1',
  port: 3000,
  databaseUrl: 'postgres://user:password@localhost:5432/projet',
  jwtSecret: 'secret-de-test',
  jwtTtlSeconds: 3600,
  bcryptCost: 12,
  corsEnabled: false,
  corsOrigins: [],
  uploadDir: './uploads',
  uploadMaxBytes: 5242880,
  uploadAllowedTypes: ['image/png'],
  securityHeaders: {},
  rateLimitMax: 100,
  rateLimitWindowMs: 60000,
  trustProxy: false,
  apiDefaultVersion: 'v1',
};

describe('validateConfig', () => {
  it('accepte une config valide', () => {
    expect(() => validateConfig(validConfig)).not.toThrow();
  });

  it('refuse un JWT_SECRET vide', () => {
    expect(() => validateConfig({ ...validConfig, jwtSecret: '' })).toThrow('JWT_SECRET');
  });

  it('refuse un DATABASE_URL vide', () => {
    expect(() => validateConfig({ ...validConfig, databaseUrl: '' })).toThrow('DATABASE_URL');
  });

  it('refuse un PORT qui n’est pas un nombre', () => {
    expect(() => validateConfig({ ...validConfig, port: Number('abc') })).toThrow('PORT');
  });

  it('refuse un PORT hors limites', () => {
    expect(() => validateConfig({ ...validConfig, port: 0 })).toThrow('PORT');
    expect(() => validateConfig({ ...validConfig, port: 70000 })).toThrow('PORT');
  });

  it('refuse un JWT_TTL_SECONDS négatif', () => {
    expect(() => validateConfig({ ...validConfig, jwtTtlSeconds: -1 })).toThrow('JWT_TTL_SECONDS');
  });

  it('refuse un BCRYPT_COST hors limites', () => {
    expect(() => validateConfig({ ...validConfig, bcryptCost: 3 })).toThrow('BCRYPT_COST');
    expect(() => validateConfig({ ...validConfig, bcryptCost: 32 })).toThrow('BCRYPT_COST');
  });

  it('refuse un UPLOAD_MAX_BYTES qui n’est pas un nombre', () => {
    expect(() => validateConfig({ ...validConfig, uploadMaxBytes: Number('abc') })).toThrow('UPLOAD_MAX_BYTES');
  });

  it('refuse un RATE_LIMIT_MAX à zéro', () => {
    expect(() => validateConfig({ ...validConfig, rateLimitMax: 0 })).toThrow('RATE_LIMIT_MAX');
  });

  it('refuse un RATE_LIMIT_WINDOW_MS non entier', () => {
    expect(() => validateConfig({ ...validConfig, rateLimitWindowMs: 1.5 })).toThrow('RATE_LIMIT_WINDOW_MS');
  });

  it('ne montre jamais la valeur du secret dans le message', () => {
    expect(() => validateConfig({ ...validConfig, port: Number('abc') })).not.toThrow('secret-de-test');
  });
});
