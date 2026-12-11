import { describeError } from '@projet/framework';
import { kernel } from './kernel.ts';

try {
  const address = await kernel.start();
  kernel.stopOnSignals();
  console.log(`API démarrée sur http://${address.host}:${address.port}`);
} catch (error) {
  console.error(`Démarrage impossible : ${describeError(error)}`);
  await kernel.stop();
  process.exitCode = 1;
}
