import { kernel } from './kernel.ts';

// Message lisible d'une erreur de démarrage. Une base injoignable donne une AggregateError (pg essaie chaque
// adresse de l'hôte, IPv6 puis IPv4) dont le message est vide : on affiche alors celui de chaque tentative.
const describeError = (error: unknown): string => {
  if (error instanceof AggregateError && error.errors.length > 0) {
    return error.errors.map(describeError).join(' ; ');
  }
  if (error instanceof Error) {
    return error.message !== '' ? error.message : error.name;
  }
  return String(error);
};

try {
  const address = await kernel.start();
  kernel.stopOnSignals();
  console.log(`API démarrée sur http://${address.host}:${address.port}`);
} catch (error) {
  console.error(`Démarrage impossible : ${describeError(error)}`);
  await kernel.stop();
  process.exitCode = 1;
}
