import { Route } from '@projet/framework';
import { adminOnly, authenticated } from './middlewares.ts';
import { login, register } from './users.ts';

type Declare = () => void;

// Niveaux d'accès : chaque route est déclarée dans le groupe qui correspond à qui peut l'appeler.
// Les noms de groupe s'ajoutent devant le nom de la route : v1.journeys.index, v2.admin.users.index...
const publicRoutes = (declare: Declare): void => {
  Route.group({}, declare);
};

const authenticatedRoutes = (declare: Declare): void => {
  Route.group({ middlewares: [authenticated] }, declare);
};

const adminRoutes = (declare: Declare): void => {
  Route.group({ prefix: '/admin', name: 'admin.', middlewares: adminOnly }, declare);
};

// Point d'entrée des routes, appelé par le kernel au démarrage.
// /v1/health et /v1/metrics sont déclarées par le kernel lui-même.
export const routes = (): void => {
  Route.group({ version: 'v1', name: 'v1.' }, () => {
    publicRoutes(() => {
      // Inscription, connexion ; liste et détail des carnets publics (forme réduite).
      Route.post('/auth/register', register).name('auth.register');
      Route.post('/auth/login', login).name('auth.login');
    });

    authenticatedRoutes(() => {
      // Profil, carnets, étapes, commentaires.
    });

    adminRoutes(() => {
      // Routes réservées au rôle admin.
    });
  });

  Route.group({ version: 'v2', name: 'v2.' }, () => {
    publicRoutes(() => {
      // Liste et détail des carnets (forme détaillée).
    });
  });
};
