import { createConsole } from '@projet/framework';
import { kernel } from './kernel.ts';

// Console de pilotage du serveur (npm run console) : start, stop, suspend, resume, port, host, status, exit.
// Le serveur ne démarre qu'à la commande « start ». Ctrl+C, Ctrl+D ou « exit » l'arrêtent proprement.
// SIGTERM (envoyé par un gestionnaire de processus) arrête aussi le serveur sans attendre la console.
kernel.stopOnSignals(['SIGTERM']);

const cli = createConsole(kernel);
await cli.closed;
// L'entrée standard peut rester ouverte (terminal) : on termine explicitement une fois le serveur arrêté.
process.exit();
