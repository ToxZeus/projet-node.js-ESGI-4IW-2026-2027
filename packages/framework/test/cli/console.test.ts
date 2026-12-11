import { createServer } from 'node:http';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockQuery, mockClose, mockCreatePool } = vi.hoisted(() => {
  const query = vi.fn();
  const close = vi.fn(async () => {});
  const createPool = vi.fn((_url: string) => ({ query, transaction: vi.fn(), close }));
  return { mockQuery: query, mockClose: close, mockCreatePool: createPool };
});

vi.mock('../../src/db/pool.ts', () => {
  return { createPool: mockCreatePool };
});

import type { KernelConsole } from '../../src/cli/console.ts';
import { createConsole, formatAddress, HELP, parseCommand } from '../../src/cli/console.ts';
import type { Config } from '../../src/config/config.ts';
import { loadConfig } from '../../src/config/config.ts';
import { json } from '../../src/http/response.ts';
import type { Kernel, StopHook } from '../../src/kernel/kernel.ts';
import { createKernel } from '../../src/kernel/kernel.ts';
import { Route } from '../../src/routing/routes.ts';

describe('parseCommand', () => {
  it.each([
    ['start', { kind: 'start' }],
    ['  STOP  ', { kind: 'stop' }],
    ['suspend', { kind: 'suspend' }],
    ['resume', { kind: 'resume' }],
    ['status', { kind: 'status' }],
    ['help', { kind: 'help' }],
    ['exit', { kind: 'exit' }],
    ['quit', { kind: 'exit' }],
    ['port 8080', { kind: 'port', port: 8080 }],
    ['port   1', { kind: 'port', port: 1 }],
    ['port 65535', { kind: 'port', port: 65535 }],
    ['host 0.0.0.0', { kind: 'host', host: '0.0.0.0' }],
    ['', { kind: 'empty' }],
    ['   ', { kind: 'empty' }],
  ])('« %s »', (line, expected) => {
    expect(parseCommand(line)).toEqual(expected);
  });

  it.each([
    ['start maintenant', 'La commande « start » ne prend pas d’argument'],
    ['port', 'Usage : port <numéro>'],
    ['port 80 81', 'Usage : port <numéro>'],
    ['port abc', 'Port invalide : « abc » (entier entre 1 et 65535)'],
    ['port 0', 'Port invalide : « 0 » (entier entre 1 et 65535)'],
    ['port 65536', 'Port invalide : « 65536 » (entier entre 1 et 65535)'],
    ['port -1', 'Port invalide : « -1 » (entier entre 1 et 65535)'],
    ['host', 'Usage : host <adresse>'],
    ['host a b', 'Usage : host <adresse>'],
    ['redemarrer', 'Commande inconnue : « redemarrer » (tapez help)'],
  ])('refuse « %s »', (line, message) => {
    expect(parseCommand(line)).toEqual({ kind: 'invalid', message });
  });
});

describe('formatAddress', () => {
  it('forme une URL, avec des crochets autour d’une adresse IPv6', () => {
    expect(formatAddress({ host: '127.0.0.1', port: 3000 })).toBe('http://127.0.0.1:3000');
    expect(formatAddress({ host: '::1', port: 3000 })).toBe('http://[::1]:3000');
  });
});

const freePort = async (): Promise<number> => {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  if (address === null || typeof address === 'string') {
    throw new Error('Adresse du serveur introuvable');
  }
  return address.port;
};

describe('createConsole', () => {
  const kernels: Kernel[] = [];
  const consoles: KernelConsole[] = [];

  const makeKernel = async (overrides: Partial<Config> = {}, hook?: StopHook): Promise<Kernel> => {
    const kernel = createKernel({
      config: {
        ...loadConfig(),
        host: '127.0.0.1',
        port: await freePort(),
        databaseUrl: 'postgres://user:pass@localhost:5432/db',
        jwtSecret: 'secret-de-test',
        ...overrides,
      },
      routes: () => {
        Route.get('/ping', () => json({ pong: true }));
      },
    });
    if (hook !== undefined) {
      kernel.onStop(hook);
    }
    kernels.push(kernel);
    return kernel;
  };

  const open = (kernel: Kernel, terminal = false): { cli: KernelConsole; input: PassThrough; output: () => string } => {
    const input = new PassThrough();
    const output = new PassThrough();
    let text = '';
    output.on('data', (chunk: Buffer) => {
      text += chunk.toString();
    });
    const cli = createConsole(kernel, { input, output, terminal });
    consoles.push(cli);
    return { cli, input, output: () => text };
  };

  const ping = async (url: string): Promise<number> => {
    const response = await fetch(`${url}/v1/ping`);
    await response.text();
    return response.status;
  };

  const urlOf = (message: string): string => {
    const match = /http:\/\/[^\s)]+/.exec(message);
    if (match === null) {
      throw new Error(`Pas d’URL dans « ${message} »`);
    }
    return match[0];
  };

  beforeEach(() => {
    mockQuery.mockReset();
    mockQuery.mockResolvedValue({ rows: [{ '?column?': 1 }], rowCount: 1 });
    mockClose.mockClear();
  });

  afterEach(async () => {
    for (const cli of consoles) {
      await cli.close();
    }
    consoles.length = 0;
    for (const kernel of kernels) {
      await kernel.stop();
    }
    kernels.length = 0;
    Route.clear();
    vi.restoreAllMocks();
  });

  it('affiche l’aide, ignore une ligne vide et explique une commande invalide', async () => {
    const { cli } = open(await makeKernel());

    expect(await cli.execute('help')).toBe(HELP);
    expect(await cli.execute('')).toBe('');
    expect(await cli.execute('port abc')).toBe('Port invalide : « abc » (entier entre 1 et 65535)');
  });

  it('démarre, refuse un second démarrage et donne l’état', async () => {
    const kernel = await makeKernel();
    const { cli } = open(kernel);

    expect(await cli.execute('status')).toBe(`État : arrêté (prochain démarrage sur http://127.0.0.1:${kernel.config.port})`);

    const started = await cli.execute('start');
    const url = urlOf(started);
    expect(started).toBe(`Serveur démarré sur ${url}`);
    expect(await ping(url)).toBe(200);

    expect(await cli.execute('start')).toBe(`Le serveur est déjà démarré sur ${url}`);
    expect(await cli.execute('status')).toBe(`État : démarré sur ${url}`);
  });

  it('suspend puis reprend le serveur', async () => {
    const kernel = await makeKernel();
    const { cli } = open(kernel);

    expect(await cli.execute('suspend')).toBe("Le serveur n'est pas démarré");
    expect(await cli.execute('resume')).toBe("Le serveur n'est pas suspendu");

    const url = urlOf(await cli.execute('start'));
    expect(await cli.execute('suspend')).toBe('Serveur suspendu : les requêtes reçoivent 503 (tapez resume pour reprendre)');
    expect(await ping(url)).toBe(503);
    expect(await cli.execute('suspend')).toBe('Le serveur est déjà suspendu');
    expect(await cli.execute('status')).toBe(`État : suspendu sur ${url}`);

    expect(await cli.execute('resume')).toBe('Serveur repris');
    expect(await ping(url)).toBe(200);
  });

  it('retient le port et l’adresse pour le prochain démarrage', async () => {
    const port = await freePort();
    const { cli } = open(await makeKernel());

    expect(await cli.execute(`port ${port}`)).toBe(`Prochain démarrage sur http://127.0.0.1:${port}`);
    expect(await cli.execute('host localhost')).toBe(`Prochain démarrage sur http://localhost:${port}`);
    expect(await cli.execute('host 127.0.0.1')).toBe(`Prochain démarrage sur http://127.0.0.1:${port}`);
    expect(await cli.execute('start')).toBe(`Serveur démarré sur http://127.0.0.1:${port}`);
    expect(await ping(`http://127.0.0.1:${port}`)).toBe(200);
  });

  it('déplace un serveur démarré sur un autre port', async () => {
    const { cli } = open(await makeKernel());
    const before = urlOf(await cli.execute('start'));
    const port = await freePort();

    expect(await cli.execute(`port ${port}`)).toBe(`Serveur déplacé sur http://127.0.0.1:${port}`);
    expect(await ping(`http://127.0.0.1:${port}`)).toBe(200);
    await expect(ping(before)).rejects.toThrow();
    expect(mockClose).not.toHaveBeenCalled();
  });

  it('garde le serveur sur son adresse si le nouveau port est pris', async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => {
      blocker.listen(0, '127.0.0.1', resolve);
    });
    const busy = blocker.address();
    if (busy === null || typeof busy === 'string') {
      throw new Error('Adresse du serveur introuvable');
    }
    const { cli } = open(await makeKernel());
    const url = urlOf(await cli.execute('start'));

    try {
      expect(await cli.execute(`port ${busy.port}`)).toMatch(/^Erreur : listen EADDRINUSE/);
      expect(await cli.execute('status')).toBe(`État : démarré sur ${url}`);
      expect(await ping(url)).toBe(200);
    } finally {
      blocker.close();
    }
  });

  it('arrête le serveur et ferme la base', async () => {
    const kernel = await makeKernel();
    const { cli } = open(kernel);

    expect(await cli.execute('stop')).toBe('Le serveur est déjà arrêté');
    await cli.execute('start');
    expect(await cli.execute('stop')).toBe('Serveur arrêté : requêtes en cours terminées, base fermée');
    expect(kernel.running).toBe(false);
    expect(mockClose).toHaveBeenCalledTimes(1);
  });

  it('affiche l’erreur d’un démarrage impossible', async () => {
    const { cli } = open(await makeKernel({ jwtSecret: '' }));

    expect(await cli.execute('start')).toBe('Erreur : JWT_SECRET est obligatoire');
  });

  it('lit les commandes saisies, affiche une invite, puis arrête le serveur à « exit »', async () => {
    const kernel = await makeKernel();
    const { cli, input, output } = open(kernel);

    input.write('start\n');
    input.write('\n');
    input.write('status\n');
    input.write('exit\n');
    await cli.closed;

    const text = output();
    expect(text).toContain('Console du serveur : tapez help pour la liste des commandes.');
    expect(text).toContain('api> ');
    expect(text).toMatch(/Serveur démarré sur http:\/\/127\.0\.0\.1:\d+/);
    expect(text).toMatch(/État : démarré sur/);
    // La ligne vide n'affiche rien d'autre qu'une nouvelle invite.
    expect(text).toMatch(/\d+\napi> api> État : démarré/);
    expect(text).toContain('Fermeture de la console\nServeur arrêté\n');
    expect(kernel.running).toBe(false);
  });

  it('arrête le serveur à la fin de l’entrée (Ctrl+D)', async () => {
    const kernel = await makeKernel();
    const { cli, input, output } = open(kernel);

    input.write('start\n');
    input.end();
    await cli.closed;

    expect(output()).toContain('Serveur arrêté\n');
    expect(kernel.booted).toBe(false);
  });

  it('se ferme sans rien arrêter si le serveur ne tourne pas', async () => {
    const { cli, output } = open(await makeKernel());

    await cli.close();

    expect(output()).not.toContain('Serveur arrêté');
  });

  it('signale une erreur d’arrêt à la fermeture, après avoir fermé la base', async () => {
    let failures = 0;
    const kernel = await makeKernel({}, () => {
      // N'échoue qu'une fois, pour que le nettoyage après le test puisse arrêter le kernel.
      failures += 1;
      if (failures === 1) {
        throw new Error('crochet en échec');
      }
    });
    const { cli, output } = open(kernel);
    await cli.execute('start');

    await cli.close();

    expect(output()).toContain('Erreur à l’arrêt : crochet en échec');
    expect(mockClose).toHaveBeenCalledTimes(1);
  });

  it('se ferme sur Ctrl+C en mode terminal', async () => {
    const kernel = await makeKernel();
    const { cli, input } = open(kernel, true);
    await cli.execute('start');

    input.write('\x03');
    await cli.closed;

    expect(kernel.running).toBe(false);
  });

  it('utilise l’entrée et la sortie standard et l’invite par défaut', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const cli = createConsole(await makeKernel());

    await cli.close();

    expect(write).toHaveBeenCalledWith('Console du serveur : tapez help pour la liste des commandes.\n');
  });

  it('accepte une invite personnalisée', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let text = '';
    output.on('data', (chunk: Buffer) => {
      text += chunk.toString();
    });
    const cli = createConsole(await makeKernel(), { input, output, prompt: 'carnets$ ' });

    await cli.close();

    expect(text).toContain('carnets$ ');
  });
});
