export interface Config {
  nodeEnv: string;
  host: string;
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  jwtTtlSeconds: number;
  bcryptCost: number;
  corsEnabled: boolean;
  corsOrigins: string[];
  uploadDir: string;
  uploadMaxBytes: number;
  uploadAllowedTypes: string[];
  securityHeaders: Record<string, string>;
  rateLimitMax: number;
  rateLimitWindowMs: number;
  trustProxy: boolean;
  apiDefaultVersion: string;
}

const readList = (value: string): string[] => {
  const result: string[] = [];
  for (const item of value.split(',')) {
    const trimmed = item.trim();
    if (trimmed !== '') {
      result.push(trimmed);
    }
  }
  return result;
};

export const loadConfig = (): Config => {
  const config: Config = {
    nodeEnv: process.env.NODE_ENV ?? 'development',
    host: process.env.HOST ?? '127.0.0.1',
    port: Number(process.env.PORT ?? 3000),
    databaseUrl: process.env.DATABASE_URL ?? '',
    jwtSecret: process.env.JWT_SECRET ?? '',
    jwtTtlSeconds: Number(process.env.JWT_TTL_SECONDS ?? 3600),
    bcryptCost: Number(process.env.BCRYPT_COST ?? 12),
    corsEnabled: process.env.CORS_ENABLED === 'true',
    corsOrigins: readList(process.env.CORS_ORIGINS ?? ''),
    uploadDir: process.env.UPLOAD_DIR ?? './uploads',
    uploadMaxBytes: Number(process.env.UPLOAD_MAX_BYTES ?? 5242880),
    uploadAllowedTypes: readList(process.env.UPLOAD_ALLOWED_TYPES ?? 'image/jpeg,image/png,image/webp'),
    securityHeaders: {
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    },
    rateLimitMax: Number(process.env.RATE_LIMIT_MAX ?? 100),
    rateLimitWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60000),
    trustProxy: process.env.TRUST_PROXY === 'true',
    apiDefaultVersion: process.env.API_DEFAULT_VERSION ?? 'v1',
  };

  return config;
};
