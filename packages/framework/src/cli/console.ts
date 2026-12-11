import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { describeError } from '../http/errors.ts';
import type { Kernel, ListenAddress, ListenOptions } from '../kernel/kernel.ts';

// Console de pilotage du serveur, en ligne de commande (node:readline) : démarrer, arrêter, suspendre,
// reprendre, changer le port et l'adresse d'écoute.

export type ConsoleCommand =
  | { kind: 'empty' }
  | { kind: 'start' }
  | { kind: 'stop' }
  | { kind: 'suspend' }
  | { kind: 'resume' }
  | { kind: 'status' }
  | { kind: 'help' }
  | { kind: 'exit' }
  | { kind: 'port'; port: number }
  | { kind: 'host'; host: string }
  | { kind: 'invalid'; message: string };

type SimpleCommand = Extract<ConsoleCommand, { kind: 'start' | 'stop' | 'suspend' | 'resume' | 'status' | 'help' | 'exit' }>;

const SIMPLE_COMMANDS: ReadonlyMap<string, SimpleCommand> = new Map<string, SimpleCommand>([
  ['start', { kind: 'start' }],
  ['stop', { kind: 'stop' }],
  ['suspend', { kind: 'suspend' }],
  ['resume', { kind: 'resume' }],
  ['status', { kind: 'status' }],
  ['help', { kind: 'help' }],
  ['exit', { kind: 'exit' }],
  ['quit', { kind: 'exit' }],
]);

export const HELP = [
  'Commandes :',
  '  start          démarrer le serveur',
  '  stop           arrêter le serveur (requêtes en cours terminées, base fermée)',
  '  suspend        suspendre : chaque requête reçoit 503, le processus et la base restent ouverts',
  '  resume         reprendre après une suspension',
  '  port <numéro>  changer le port (déplace l’écoute si le serveur tourne)',
  '  host <adresse> changer l’adresse d’écoute (127.0.0.1, 0.0.0.0...)',
  '  status         état du serveur et adresse',
  '  help           cette aide',
  '  exit, quit     arrêter le serveur et quitter (aussi Ctrl+C ou Ctrl+D)',
].join('\n');

const MAX_PORT = 65_535;

// Fonction pure : transforme une ligne saisie en commande, sans rien exécuter.
export const parseCommand = (line: string): ConsoleCommand => {
  const words = line.trim() === '' ? [] : line.trim().split(/\s+/);
  if (words.length === 0) {
    return { kind: 'empty' };
  }

  const name = words[0].toLowerCase();
  const args = words.slice(1);

  const simple = SIMPLE_COMMANDS.get(name);
  if (simple !== undefined) {
    return args.length === 0 ? simple : { kind: 'invalid', message: `La commande « ${name} » ne prend pas d’argument` };
  }

  if (name === 'port') {
    if (args.length !== 1) {
      return { kind: 'invalid', message: 'Usage : port <numéro>' };
    }
    const port = Number(args[0]);
    if (!/^\d+$/.test(args[0]) || port < 1 || port > MAX_PORT) {
      return { kind: 'invalid', message: `Port invalide : « ${args[0]} » (entier entre 1 et ${MAX_PORT})` };
    }
    return { kind: 'port', port };
  }

  if (name === 'host') {
    return args.length === 1 ? { kind: 'host', host: args[0] } : { kind: 'invalid', message: 'Usage : host <adresse>' };
  }

  return { kind: 'invalid', message: `Commande inconnue : « ${name} » (tapez help)` };
};

// Une adresse IPv6 est entourée de crochets dans une URL.
export const formatAddress = (address: ListenAddress): string => {
  const host = address.host.includes(':') ? `[${address.host}]` : address.host;
  return `http://${host}:${address.port}`;
};

export interface ConsoleOptions {
  input?: Readable;
  output?: Writable;
  prompt?: string;
  // Mode terminal de readline (Ctrl+C, historique) ; par défaut, celui de la sortie.
  terminal?: boolean;
}

export interface KernelConsole {
  // Exécute une ligne comme si elle avait été saisie, et renvoie le message affiché.
  execute: (line: string) => Promise<string>;
  // Ferme la console : le serveur est arrêté s'il tourne.
  close: () => Promise<void>;
  // Résolue quand la console est fermée et le serveur arrêté.
  readonly closed: Promise<void>;
}

export const createConsole = (kernel: Kernel, options: ConsoleOptions = {}): KernelConsole => {
  const output = options.output ?? process.stdout;
  const rl = createInterface({
    input: options.input ?? process.stdin,
    output,
    prompt: options.prompt ?? 'api> ',
    terminal: options.terminal,
  });

  // Adresse du prochain démarrage : celle de la configuration, modifiable par « port » et « host ».
  let target: ListenAddress = { host: kernel.config.host, port: kernel.config.port };
  let closing = false;
  // Les commandes s'exécutent l'une après l'autre, même si plusieurs lignes arrivent pendant un arrêt.
  let queue: Promise<void> = Promise.resolve();

  const write = (message: string): void => {
    if (message !== '') {
      output.write(`${message}\n`);
    }
  };

  const describeState = (): string => {
    if (kernel.address === null) {
      return `arrêté (prochain démarrage sur ${formatAddress(target)})`;
    }
    return `${kernel.suspended ? 'suspendu' : 'démarré'} sur ${formatAddress(kernel.address)}`;
  };

  const relocate = async (change: ListenOptions): Promise<string> => {
    const next: ListenAddress = { host: change.host ?? target.host, port: change.port ?? target.port };
    if (!kernel.running) {
      target = next;
      return `Prochain démarrage sur ${formatAddress(target)}`;
    }
    target = await kernel.changeAddress(next);
    return `Serveur déplacé sur ${formatAddress(target)}`;
  };

  const run = async (command: ConsoleCommand): Promise<string> => {
    switch (command.kind) {
      case 'empty':
        return '';
      case 'invalid':
        return command.message;
      case 'help':
        return HELP;
      case 'status':
        return `État : ${describeState()}`;
      case 'start': {
        if (kernel.running) {
          return `Le serveur est déjà ${describeState()}`;
        }
        target = await kernel.start(target);
        return `Serveur démarré sur ${formatAddress(target)}`;
      }
      case 'stop': {
        if (!kernel.booted) {
          return 'Le serveur est déjà arrêté';
        }
        await kernel.stop();
        return 'Serveur arrêté : requêtes en cours terminées, base fermée';
      }
      case 'suspend': {
        if (!kernel.running) {
          return "Le serveur n'est pas démarré";
        }
        if (kernel.suspended) {
          return 'Le serveur est déjà suspendu';
        }
        kernel.suspend();
        return 'Serveur suspendu : les requêtes reçoivent 503 (tapez resume pour reprendre)';
      }
      case 'resume': {
        if (!kernel.suspended) {
          return "Le serveur n'est pas suspendu";
        }
        kernel.resume();
        return 'Serveur repris';
      }
      case 'port':
        return relocate({ port: command.port });
      case 'host':
        return relocate({ host: command.host });
      case 'exit':
        rl.close();
        return 'Fermeture de la console';
    }
  };

  const execute = async (line: string): Promise<string> => {
    try {
      return await run(parseCommand(line));
    } catch (error) {
      return `Erreur : ${describeError(error)}`;
    }
  };

  // À la fermeture (exit, Ctrl+C, Ctrl+D ou fin de l'entrée), le serveur est arrêté proprement.
  const stopKernel = async (): Promise<void> => {
    if (!kernel.booted) {
      return;
    }
    try {
      await kernel.stop();
      write('Serveur arrêté');
    } catch (error) {
      write(`Erreur à l’arrêt : ${describeError(error)}`);
    }
  };

  const closed = new Promise<void>((resolve) => {
    rl.once('close', () => {
      closing = true;
      queue = queue.then(stopKernel).then(resolve);
    });
  });

  rl.on('line', (line) => {
    queue = queue.then(async () => {
      write(await execute(line));
      if (!closing) {
        rl.prompt();
      }
    });
  });

  rl.on('SIGINT', () => {
    rl.close();
  });

  write('Console du serveur : tapez help pour la liste des commandes.');
  rl.prompt();

  return {
    execute,
    close: () => {
      rl.close();
      return closed;
    },
    closed,
  };
};
