import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as framework from '../src/index.ts';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

const listSources = async (dir: string): Promise<string[]> => {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listSources(path)));
    } else if (entry.name.endsWith('.ts') && path !== join(SRC, 'index.ts')) {
      files.push(`./${relative(SRC, path).replaceAll('\\', '/')}`);
    }
  }
  return files;
};

describe('API publique du framework', () => {
  it('expose sa version', () => {
    expect(framework.VERSION).toBe('1.0.0');
  });

  it('exporte chaque module du framework depuis index.ts', async () => {
    const index = await readFile(join(SRC, 'index.ts'), 'utf8');

    const missing = (await listSources(SRC)).filter((file) => !index.includes(`export * from '${file}';`));

    expect(missing).toEqual([]);
  });

  it('expose les briques qu’une application utilise', () => {
    const expected = [
      'createKernel',
      'loadConfig',
      'Route',
      'json',
      'stream',
      'events',
      'websocket',
      'createWebSocketRooms',
      'closeWebSockets',
      'HttpError',
      'validate',
      'object',
      'from',
      'insertInto',
      'createPool',
      'authenticate',
      'requireRole',
      'hashPassword',
      'signToken',
      'compression',
      'cors',
      'logger',
      'createRateLimiter',
      'securityHeaders',
      'trustProxy',
      'createConsole',
      'parseCommand',
      'describeError',
      'jsonBody',
      'upload',
      'serveFiles',
    ];

    const missing = expected.filter((name) => !(name in framework));

    expect(missing).toEqual([]);
  });
});
