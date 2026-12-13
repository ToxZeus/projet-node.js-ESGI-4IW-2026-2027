import { Route } from '@projet/framework';
import { journeyActivity } from './activity.ts';
import { journeyLive } from './live.ts';
import { listUsers, updateUserRole } from './admin.ts';
import { createComment, deleteComment, listComments } from './comments.ts';
import {
  coverUpload,
  createJourney,
  deleteJourney,
  listJourneysV1,
  listJourneysV2,
  replaceJourney,
  showJourneyV1,
  showJourneyV2,
  updateJourney,
} from './journeys.ts';
import { serveCover, servePhoto } from './media.ts';
import { adminOnly, authenticated } from './middlewares.ts';
import { avatarUpload, editAvatar, editProfile, logout, serveAvatars, showProfile } from './profile.ts';
import { addStep, moveStep, photoUpload } from './steps.ts';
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
      Route.get('/avatars/{path*}', serveAvatars).name('avatars.show');
      // Couvertures et photos : servies seulement si leur carnet est lisible par l'appelant (jeton facultatif).
      Route.get('/covers/{path*}', serveCover).name('covers.show');
      Route.get('/photos/{path*}', servePhoto).name('photos.show');
      Route.get('/journeys', listJourneysV1).name('journeys.index');
      Route.get('/journeys/{id}', showJourneyV1).name('journeys.show');
      Route.get('/journeys/{id}/comments', listComments).name('comments.index');
      Route.get('/journeys/{id}/activity', journeyActivity).name('journeys.activity');
      Route.ws('/journeys/{id}/live', journeyLive).name('journeys.live');
    });

    authenticatedRoutes(() => {
      // Profil, carnets, étapes, commentaires.
      Route.get('/me', showProfile).name('me.show');
      Route.patch('/me', editProfile).name('me.update');
      Route.put('/me/avatar', editAvatar).name('me.avatar').middleware(avatarUpload);
      Route.post('/auth/logout', logout).name('auth.logout');
      Route.post('/journeys', createJourney).name('journeys.store').middleware(coverUpload);
      Route.put('/journeys/{id}', replaceJourney).name('journeys.replace').middleware(coverUpload);
      Route.patch('/journeys/{id}', updateJourney).name('journeys.update').middleware(coverUpload);
      Route.delete('/journeys/{id}', deleteJourney).name('journeys.destroy');
      Route.post('/journeys/{id}/steps', addStep).name('steps.store').middleware(photoUpload);
      Route.patch('/journeys/{id}/steps/{stepId}/position', moveStep).name('steps.move');
      Route.post('/journeys/{id}/comments', createComment).name('comments.store');
      Route.delete('/journeys/{id}/comments/{commentId}', deleteComment).name('comments.destroy');
    });

    adminRoutes(() => {
      // Routes réservées au rôle admin : 401 sans jeton, 403 avec un jeton de simple utilisateur.
      Route.get('/users', listUsers).name('users.index');
      Route.patch('/users/{id}/role', updateUserRole).name('users.role');
    });
  });

  Route.group({ version: 'v2', name: 'v2.' }, () => {
    publicRoutes(() => {
      // Liste et détail des carnets (forme détaillée).
      Route.get('/journeys', listJourneysV2).name('journeys.index');
      Route.get('/journeys/{id}', showJourneyV2).name('journeys.show');
    });
  });
};
