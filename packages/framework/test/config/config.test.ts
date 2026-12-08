import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config/config.ts';

describe('loadConfig', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('utilise les valeurs par défaut quand les variables sont absentes', () => {
    vi.stubEnv('NODE_ENV', undefined);
    vi.stubEnv('HOST', undefined);
    vi.stubEnv('PORT', undefined);
    vi.stubEnv('CORS_ENABLED', undefined);
    vi.stubEnv('CORS_ORIGINS', undefined);
    vi.stubEnv('API_DEFAULT_VERSION', undefined);
    vi.stubEnv('TRUST_PROXY', undefined);

    const config = loadConfig();

    expect(config.nodeEnv).toBe('development');
    expect(config.host).toBe('127.0.0.1');
    expect(config.port).toBe(3000);
    expect(config.corsEnabled).toBe(false);
    expect(config.corsOrigins).toEqual([]);
    expect(config.apiDefaultVersion).toBe('v1');
    expect(config.trustProxy).toBe(false);
  });

  it('ne donne aucune valeur par défaut aux secrets', () => {
    vi.stubEnv('JWT_SECRET', undefined);
    vi.stubEnv('DATABASE_URL', undefined);

    const config = loadConfig();

    expect(config.jwtSecret).toBe('');
    expect(config.databaseUrl).toBe('');
  });

  it('lit les variables et convertit les nombres', () => {
    vi.stubEnv('PORT', '8080');
    vi.stubEnv('JWT_SECRET', 'mon-secret');
    vi.stubEnv('TRUST_PROXY', 'true');

    const config = loadConfig();

    expect(config.trustProxy).toBe(true);
    expect(config.port).toBe(8080);
    expect(config.jwtSecret).toBe('mon-secret');
  });

  it('active le CORS et découpe la liste des origines', () => {
    vi.stubEnv('CORS_ENABLED', 'true');
    vi.stubEnv('CORS_ORIGINS', 'https://a.fr, https://b.fr,');

    const config = loadConfig();

    expect(config.corsEnabled).toBe(true);
    expect(config.corsOrigins).toEqual(['https://a.fr', 'https://b.fr']);
  });
});
