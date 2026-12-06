import { createKernel } from '@projet/framework';
import { config } from './config.ts';
import { globalMiddlewares, rateLimiter } from './middlewares.ts';
import { routes } from './routes.ts';

// Le kernel de l'application, exporté une seule fois. Les contrôleurs y accèdent à la base par kernel.db.
export const kernel = createKernel({
  config,
  routes,
  middlewares: globalMiddlewares,
});

kernel.onStop(() => {
  rateLimiter.stop();
});
