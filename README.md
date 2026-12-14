# Carnets de voyage : un framework HTTP Node.js et son API

Projet Node.js de 4IW (ESGI, 2026-2027) : un **framework HTTP écrit de zéro en TypeScript**, sans dépendance web (ni Express, ni Fastify, ni ORM), et une **API de carnets de voyage partagés** construite avec lui.

**API en ligne : <https://api.hugochichkine.com>** (par exemple [`/v1/health`](https://api.hugochichkine.com/v1/health) ou [`/v1/journeys`](https://api.hugochichkine.com/v1/journeys))

Équipe : Quentin BONHOURE, Johan LEDOUX, Hugo CHICHKINE.

## Sommaire

- [Organisation du dépôt](#organisation-du-dépôt)
- [Démarrage rapide](#démarrage-rapide)
- [Développement](#développement)
- [Scripts npm](#scripts-npm)
- [Configuration](#configuration)
- [L'API](#lapi)
- [Le framework](#le-framework)
- [Console de pilotage](#console-de-pilotage)
- [Flux d'activité en direct](#flux-dactivité-en-direct)
- [WebSocket en direct](#websocket-en-direct)
- [Tests et couverture](#tests-et-couverture)
- [Sécurité](#sécurité)
- [Déploiement](#déploiement)
- [Choix techniques et limites connues](#choix-techniques-et-limites-connues)
- [Dépendances](#dépendances)

---

## Organisation du dépôt

Monorepo npm à deux paquets. L'application importe le framework par `@projet/framework`, un lien de workspace vers ses sources TypeScript : une modification du framework est visible immédiatement par l'application, sans étape de publication.

```text
packages/framework/      Le framework (@projet/framework), seul code testé
  src/kernel/              cycle de vie (boot, start, stop), arrêt gracieux, /health et /metrics
  src/config/              configuration lue depuis l'environnement, validée au démarrage
  src/routing/             motifs de route, routeur en arbre, registre statique, groupes, URL nommées, pipeline
  src/http/                contexte, corps JSON, query, réponses et formats, erreurs typées
  src/middlewares/         auth, CORS, compression, logger, limite de débit, en-têtes de sécurité, proxy
  src/validation/          validateur maison (schémas, 422 champ par champ)
  src/db/                  pool PostgreSQL, transactions, Query Builder
  src/auth/                hachage bcrypt, jetons JWT
  src/files/               téléversement multipart en streaming, service de fichiers
  src/cli/                 console de pilotage du serveur (node:readline)
  test/                    tests vitest, couverture 100 % bloquante

apps/api/                L'application « carnets de voyage » (@projet/api)
  src/                     routes, contrôleurs, configuration métier
  migrations/              schéma SQL (001 à 006), joué à la création de la base

Dockerfile               image de production multi-étapes (bundle rolldown, utilisateur non root)
docker-compose.yml       PostgreSQL, API, et Caddy en option (profil « caddy »)
Caddyfile                reverse proxy HTTPS du profil « caddy »
deploy/                  service systemd, script de déploiement, exemple de surcharge Compose
.github/workflows/       CI (typecheck, tests, build) et déploiement automatique
```

## Démarrage rapide

La façon la plus simple de lancer la base et l'API. Prérequis : Docker avec Compose v2.

```bash
cp .env.example .env
# Dans .env, renseigner au minimum :
#   POSTGRES_PASSWORD=un-mot-de-passe        (lettres et chiffres : il est placé dans une URL)
#   JWT_SECRET=...                           (node -e "console.log(require('crypto').randomBytes(48).toString('hex'))")
docker compose up -d --build --wait
curl http://127.0.0.1:3000/v1/health        # {"status":"ok","database":"ok"}
```

`--wait` attend que la base et l'API soient saines, et échoue sinon. Les migrations de `apps/api/migrations` sont jouées à la première création du volume de la base. Pour tout arrêter : `docker compose down` (ajouter `-v` pour effacer aussi la base et les fichiers téléversés).

## Développement

Prérequis : Node.js 24 ou plus, et un PostgreSQL joignable. En développement, l'API tourne avec `tsx`, sans build, et redémarre à chaque modification.

```bash
npm ci

# Une base PostgreSQL locale, avec les migrations jouées à sa création :
docker run -d --name projet-db -e POSTGRES_USER=user -e POSTGRES_PASSWORD=password -e POSTGRES_DB=projet \
  -p 5432:5432 -v "$(pwd)/apps/api/migrations:/docker-entrypoint-initdb.d:ro" postgres:17

cp .env.example .env          # DATABASE_URL correspond déjà à la base ci-dessus ; renseigner JWT_SECRET
npm run dev                   # http://127.0.0.1:3000
```

Pour repartir d'une base vide : `docker rm -f projet-db`, puis relancer la commande `docker run`.

## Scripts npm

| Commande | Rôle |
| --- | --- |
| `npm run dev` | Lance l'API avec `tsx watch` (lit `.env`), redémarre à chaque modification |
| `npm run console` | Ouvre la [console de pilotage](#console-de-pilotage) du serveur (lit `.env`) |
| `npm run demo:data -- <url>` | Remplit une API avec des données de démo : 5 comptes, les 5 carnets de la démo (n° 1 à 4 publics, n° 5 privé) et 66 carnets d'un catalogue (60 publics), avec des étapes datées de 2024 à 2026, des photos et des commentaires. Écrit aussi un fichier SQL qui répartit les dates de création des carnets du catalogue, à lancer sur le serveur. Passe par l'API publique (local ou production). Le mot de passe des comptes vient de `DEMO_PASSWORD`, ou est demandé au lancement. Le script peut être relancé : rien n'est créé en double |
| `npm run typecheck` | Vérifie les types avec `tsc --noEmit`, sur tout le monorepo |
| `npm test` | Tests vitest avec couverture. **Échoue si une mesure descend sous 100 %** |
| `npm run build` | Bundle de production avec rolldown : `apps/api/dist/main.js` |
| `npm start` | Lance le bundle de production |

La CI (`.github/workflows/ci.yml`) enchaîne `npm ci`, le typecheck, les tests, une preuve que le seuil de couverture est bloquant (voir [Tests et couverture](#tests-et-couverture)), puis le build. Le typecheck est une étape distincte du build : rolldown ne vérifie pas les types.

## Configuration

Toute la configuration vient de variables d'environnement, lues à un seul endroit (`loadConfig` du framework) et **validées au démarrage** : une valeur invalide arrête le démarrage avec un message qui nomme la variable fautive. Les secrets n'ont aucune valeur par défaut. Le fichier `.env` n'est jamais versionné (`.gitignore`) ; `.env.example` sert de modèle.

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `NODE_ENV` | `development` | En `production`, une erreur interne renvoie un message générique, sans pile d'appels |
| `HOST`, `PORT` | `127.0.0.1`, `3000` | Adresse d'écoute (`0.0.0.0` dans un conteneur) |
| `DATABASE_URL` | aucun, **obligatoire** | Chaîne de connexion PostgreSQL |
| `JWT_SECRET` | aucun, **obligatoire** | Secret de signature des jetons |
| `JWT_TTL_SECONDS` | `3600` | Durée de vie d'un jeton |
| `BCRYPT_COST` | `12` | Coût du hachage des mots de passe |
| `CORS_ENABLED`, `CORS_ORIGINS` | `false`, vide | Activation de CORS et origines autorisées, séparées par des virgules |
| `UPLOAD_DIR` | `./uploads` | Dossier des fichiers téléversés |
| `UPLOAD_MAX_BYTES` | `5242880` | Taille maximale d'un corps de requête ou d'un fichier (5 Mio) |
| `UPLOAD_ALLOWED_TYPES` | `image/jpeg,image/png,image/webp` | Types d'images acceptés |
| `RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_MS` | `100`, `60000` | Requêtes autorisées par adresse IP et par fenêtre glissante |
| `TRUST_PROXY` | `false` | Lire l'adresse du client dans `X-Forwarded-For` (derrière un reverse proxy) |
| `API_DEFAULT_VERSION` | `v1` | Version servie pour une route déclarée sans version |

Variables propres à Docker Compose : `POSTGRES_USER`, `POSTGRES_PASSWORD` (**obligatoire**), `POSTGRES_DB`, `API_PORT`, `COMPOSE_PROFILES` et `DOMAIN` (voir [Déploiement](#déploiement)). Dans les conteneurs, `docker-compose.yml` impose `NODE_ENV=production`, `HOST`, `PORT`, `UPLOAD_DIR`, `TRUST_PROXY=true`, et construit `DATABASE_URL` à partir de `POSTGRES_*`.

## L'API

### Conventions

- **Versions** : toutes les routes sont préfixées par leur version (`/v1/...`, `/v2/...`). Les deux versions cohabitent : un client v1 n'est pas affecté par la v2.
- **Authentification** : `Authorization: Bearer <jeton>`, obtenu par `POST /v1/auth/login`. Le jeton contient l'identifiant et le rôle (`user` ou `admin`), et expire au bout d'une heure par défaut. Sur les routes publiques, le jeton est facultatif : il donne accès en plus à ses carnets privés.
- **Corps** : JSON (`Content-Type: application/json`), ou formulaire `multipart/form-data` pour les routes qui acceptent une image. Toute entrée est validée ; les champs inconnus, comme un `authorId`, sont ignorés : l'auteur vient toujours du jeton.
- **Pagination** : `limit` (20 par défaut, **ramené à 50 au maximum**, sans erreur) et `offset`. Les listes renvoient `{ "data": [...], "total", "limit", "offset" }`.
- **Images** : les réponses contiennent des URL (`avatarUrl`, `coverUrl`, `photoUrl`). Une couverture ou une photo n'est servie que si son carnet est lisible par l'appelant.
- **Ressources d'autrui** : un carnet privé, ou un carnet qu'on ne possède pas et qu'on veut modifier, répond **404** et non 403, pour ne pas révéler qu'il existe.

### Format d'erreur

Toutes les erreurs, y compris celles du routeur (404, 405) et des middlewares (401, 413, 429…), ont la même forme :

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Données invalides", "details": [{ "path": "email", "message": "Doit être une chaîne de caractères" }] } }
```

| Statut | Codes |
| --- | --- |
| 400 | `INVALID_JSON`, `INVALID_PATH`, `MALFORMED_MULTIPART`, `REQUEST_ABORTED` |
| 401 | `UNAUTHORIZED` (jeton absent, invalide ou expiré), `INVALID_CREDENTIALS` |
| 403 | `FORBIDDEN` (rôle insuffisant), `CORS_FORBIDDEN` |
| 404 | `NOT_FOUND` |
| 405 | `METHOD_NOT_ALLOWED`, avec l'en-tête `Allow` |
| 409 | `CONFLICT` |
| 413 | `PAYLOAD_TOO_LARGE`, `FIELD_TOO_LARGE`, `TOO_MANY_FILES` |
| 415 | `UNSUPPORTED_MEDIA_TYPE`, `UNSUPPORTED_FILE_TYPE` |
| 422 | `VALIDATION_ERROR`, avec le détail champ par champ |
| 429 | `TOO_MANY_REQUESTS`, avec l'en-tête `Retry-After` |
| 500 | `INTERNAL_ERROR` (message générique en production) |
| 503 | `SERVICE_UNAVAILABLE` (base injoignable, sur `/v1/health`) |

### Routes

**État** (déclarées par le kernel)

| Méthode | Route | Rôle |
| --- | --- | --- |
| GET | `/v1/health` | Santé de l'API et de la base (200, ou 503) |
| GET | `/v1/metrics` | Requêtes par statut, durées, mémoire, effet de la compression |

**Comptes**

| Méthode | Route | Accès | Rôle |
| --- | --- | --- | --- |
| POST | `/v1/auth/register` | public | Inscription (`email`, `password`, `displayName?`). Courriel déjà pris : 409, sans révéler que le compte existe |
| POST | `/v1/auth/login` | public | Connexion : `{ token, expiresIn }`. Même réponse 401, et même durée, pour un compte inexistant et un mauvais mot de passe |
| POST | `/v1/auth/logout` | connecté | 204. L'API est sans état : le client abandonne son jeton, qui expire de lui-même |
| GET | `/v1/me` | connecté | Profil courant : nom, rôle, URL de l'avatar |
| PATCH | `/v1/me` | connecté | Changer de nom affiché (`displayName`) |
| PUT | `/v1/me/avatar` | connecté | Téléverser un avatar (multipart, champ `avatar`) |
| GET | `/v1/avatars/{path*}` | public | Servir un avatar |

**Carnets**

| Méthode | Route | Accès | Rôle |
| --- | --- | --- | --- |
| GET | `/v1/journeys` | public | Liste, **forme réduite** : id, titre, résumé, date de création, nombre d'étapes |
| GET | `/v2/journeys` | public | Liste, **forme détaillée** : en plus l'auteur, la couverture, les tags, la date de modification |
| GET | `/v1/journeys/{id}` | public | Détail : carnet, auteur, étapes triées par position, nombre de commentaires |
| GET | `/v2/journeys/{id}` | public | Détail avec étapes **et commentaires**, résolus en un seul aller-retour à la base |
| POST | `/v1/journeys` | connecté | Création : `title`, `summary?`, `visibility?` (`private` par défaut), `tags?`, image `cover?` |
| PUT | `/v1/journeys/{id}` | propriétaire | Remplacement complet. Un champ absent reprend sa valeur par défaut : sans `visibility`, le carnet redevient privé |
| PATCH | `/v1/journeys/{id}` | propriétaire | Modification partielle, nouvelle couverture possible |
| DELETE | `/v1/journeys/{id}` | propriétaire | Suppression, avec ses étapes, commentaires et images |
| GET | `/v1/journeys/{id}/activity` | lecteur | Flux d'activité en direct (Server-Sent Events) : nouvelle étape, nouveau commentaire |
| WS | `/v1/journeys/{id}/live` | lecteur | Salon WebSocket : présence des lecteurs et discussion en direct |

Filtres de la liste : `authorId`, `visibility`, `search` (titre et résumé), `sort` (`createdAt`, `stepsCount`, `commentsCount`), `order` (`asc`, `desc`), `limit`, `offset`. Exemple : `/v2/journeys?search=japon&sort=stepsCount&order=desc&limit=10`.

**Étapes et commentaires**

| Méthode | Route | Accès | Rôle |
| --- | --- | --- | --- |
| POST | `/v1/journeys/{id}/steps` | propriétaire | Ajout d'une étape : `title`, `description?`, `stepDate` (AAAA-MM-JJ), `position?`, image `photo?` |
| PATCH | `/v1/journeys/{id}/steps/{stepId}/position` | propriétaire | Déplacement d'une étape : `{ "position": 0 }` |
| GET | `/v1/journeys/{id}/comments` | lecteur | Commentaires paginés, du plus ancien au plus récent, contenu échappé |
| POST | `/v1/journeys/{id}/comments` | connecté et lecteur | Commenter un carnet lisible (`content`) |
| DELETE | `/v1/journeys/{id}/comments/{commentId}` | auteur du commentaire, propriétaire du carnet ou admin | Suppression logique : le commentaire reste en base, mais disparaît des listes |

Les étapes sont numérotées 0, 1, 2… sans trou : insérer ou déplacer une étape décale les autres, dans une transaction. Sans position, l'étape va à la fin ; une position trop grande est ramenée à la fin.

**Images des carnets**

| Méthode | Route | Rôle |
| --- | --- | --- |
| GET | `/v1/covers/{path*}` | Couverture d'un carnet, si le carnet est lisible par l'appelant |
| GET | `/v1/photos/{path*}` | Photo d'une étape, si le carnet est lisible par l'appelant |

**Administration** (`/v1/admin`, rôle `admin` : 401 sans jeton, 403 avec un jeton de simple utilisateur)

| Méthode | Route | Rôle |
| --- | --- | --- |
| GET | `/v1/admin/users` | Utilisateurs paginés, filtre `role` |
| PATCH | `/v1/admin/users/{id}/role` | Changer un rôle (`{ "role": "admin" }`). Pas le sien (409). Effet au prochain jeton de l'utilisateur |

### Exemple

```bash
API=https://api.hugochichkine.com
curl -X POST $API/v1/auth/register -H 'Content-Type: application/json' -d '{"email":"moi@exemple.fr","password":"motdepasse1"}'
TOKEN=$(curl -s -X POST $API/v1/auth/login -H 'Content-Type: application/json' -d '{"email":"moi@exemple.fr","password":"motdepasse1"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
curl -X POST $API/v1/journeys -H "Authorization: Bearer $TOKEN" -F title=Japon -F visibility=public -F 'tags=asie, train' -F cover=@photo.jpg
```

## Le framework

`@projet/framework` fournit tout ce qu'utilise l'application, sans dépendance web ni conteneur d'injection de dépendances. Il est exporté par un point d'entrée unique, `packages/framework/src/index.ts`, rangé par domaine.

```ts
import { createKernel, json, loadConfig, object, Route, string, validate } from '@projet/framework';

const config = loadConfig();

const kernel = createKernel({
  config,
  routes: () => {
    Route.group({ version: 'v1', name: 'v1.' }, () => {
      Route.get('/hello/{name}', (ctx) => json({ hello: ctx.params.name })).name('hello');
      Route.post('/echo', (ctx) => json(validate(object({ message: string({ min: 1 }) }), ctx.body)));
    });
  },
});

await kernel.start();      // valide la config, ouvre la base, enregistre les routes, écoute
kernel.stopOnSignals();    // SIGTERM / SIGINT : arrêt gracieux
```

| Domaine | Ce qu'il fait |
| --- | --- |
| **Kernel** | `boot`, `start`, `stop`. Configuration validée, base ouverte et vérifiée (`SELECT 1`), routes enregistrées, `/health` et `/metrics`. **Arrêt gracieux** : il n'accepte plus de connexions, laisse finir les requêtes en cours (10 s au plus), lance les crochets d'arrêt, puis ferme la base |
| **Routage** | Motifs `{param}`, extension fixe (`{id}.json`), fin de chemin (`{path*}`). Routeur en arbre, où les **routes statiques passent avant les dynamiques**. 404, 405 avec `Allow` |
| **Registre** | `Route.get/post/put/patch/delete/ws`, noms uniques, groupes imbriqués (préfixe, version, nom, middlewares), `Route.url(nom, params, query)`, `Route.clear()` |
| **Pipeline** | Middlewares **en oignon**, dans l'ordre global, puis groupe, puis route. Court-circuit possible, une seule réponse envoyée, erreurs asynchrones capturées |
| **Réponses** | JSON par défaut, puis `text`, `html`, `xml`, `stream`, `events` (Server-Sent Events) et `websocket` (RFC 6455 natif avec `createWebSocketRooms`). Les formats sont ouverts : `registerFormat(nom, { contentType, serialize })` en ajoute un sans modifier le framework |
| **Validation** | `string`, `integer`, `number`, `boolean`, `enumOf`, `array`, `object`, `optional`, `defaultValue`. Le type de sortie est inféré, et `validate` lève un 422 détaillé champ par champ |
| **Base** | Pool `pg`, `transaction(callback)`. Query Builder : `from`, `insertInto`, `updateTable`, `deleteFrom`, jointures, agrégations, `groupBy`, tri limité à une liste de colonnes, pagination, `ON CONFLICT DO NOTHING`. **Les valeurs sont toujours passées en paramètres** (`$1`), et les identifiants vérifiés |
| **Fichiers** | Multipart **en streaming**, avec contre-pression, taille maximale, types autorisés vérifiés par signature d'octets, nom généré (UUID). Service de fichiers en streaming, qui refuse les chemins forgés |
| **Middlewares** | `authenticate`, `requireRole`, `cors`, `securityHeaders`, `createRateLimiter`, `compression` (gzip, deflate ou brotli selon `Accept-Encoding`, taille minimale, `Vary`), `logger`, `jsonBody`, `trustProxy` |
| **Console** | `createConsole(kernel)` : pilotage du serveur avec `node:readline` (voir ci-dessous). `parseCommand` est une fonction pure, qui transforme une ligne en commande sans rien exécuter |

## Console de pilotage

`npm run console` ouvre une console qui pilote le serveur depuis le terminal (bonus « interface de commande », `node:readline`). Le serveur ne démarre qu'à la commande `start`.

```text
Console du serveur : tapez help pour la liste des commandes.
api> start
Serveur démarré sur http://127.0.0.1:3000
api> suspend
Serveur suspendu : les requêtes reçoivent 503 (tapez resume pour reprendre)
api> resume
Serveur repris
api> port 3001
Serveur déplacé sur http://127.0.0.1:3001
api> exit
Fermeture de la console
Serveur arrêté
```

| Commande | Effet |
| --- | --- |
| `start` | Démarre le serveur : configuration validée, base ouverte, routes enregistrées, écoute |
| `stop` | Arrêt gracieux : les requêtes en cours se terminent, puis la base est fermée. `start` relance tout |
| `suspend` | Chaque requête reçoit un 503 `SERVICE_UNAVAILABLE` avec `Retry-After`. Le processus, la base et les connexions restent ouverts : la reprise est immédiate |
| `resume` | Reprend après une suspension |
| `port <numéro>`, `host <adresse>` | Change le port ou l'adresse d'écoute. Si le serveur tourne, l'écoute est déplacée sans fermer la base ; si la nouvelle adresse est indisponible, le serveur reste sur l'ancienne et l'erreur est affichée. Sinon, la valeur est retenue pour le prochain `start` |
| `status` | État (démarré, suspendu, arrêté) et adresse |
| `help` | Liste des commandes |
| `exit`, `quit`, Ctrl+C, Ctrl+D | Arrête le serveur proprement, puis quitte |

Les commandes s'exécutent l'une après l'autre, dans l'ordre de saisie. Une erreur (port déjà pris, base injoignable…) est affichée sans fermer la console. La console s'appuie sur des méthodes du kernel, utilisables aussi sans elle : `suspend()`, `resume()`, `changeAddress({ host, port })`, `address` et `suspended`.

## Flux d'activité en direct

Bonus « Server-Sent Events ». `GET /v1/journeys/{id}/activity` garde la réponse ouverte et envoie un événement à chaque nouvelle étape ou nouveau commentaire du carnet, à tous ceux qui peuvent le lire.

```bash
curl -N $API/v1/journeys/1/activity                                     # carnet public
curl -N -H "Authorization: Bearer $TOKEN" $API/v1/journeys/1/activity   # carnet privé
```

```text
: ok

event: step.created
data: {"id":5,"title":"Reykjavik",…}

event: comment.created
data: {"id":9,"content":"Superbe !",…}
```

Un contrôleur choisit ce format en renvoyant `events(...)` au lieu de `json(...)`. Il n'écrit aucun en-tête : le framework pose `Content-Type: text/event-stream` et `Cache-Control: no-cache`, et met chaque message au format `event:` / `data:`.

```ts
Route.get('/horloge', () => events((channel) => {
  const timer = setInterval(() => channel.send({ event: 'tick', data: Date.now() }), 1000);
  return () => clearInterval(timer);
}));
```

- **Droits** : les mêmes que pour lire le carnet. Le jeton passe dans l'en-tête `Authorization`, jamais dans l'URL, qui finit dans les logs.
- Un commentaire `: ping` part toutes les 15 s, pour que les proxys ne coupent pas le flux. Les flux ne sont pas compressés, et le kernel les ferme à l'arrêt.

## WebSocket en direct

Bonus « WebSocket » (4.2 du sujet), implémenté sans dépendance externe (`node:http` `upgrade`, `node:crypto` et codec de trames RFC 6455). `Route.ws('/journeys/{id}/live', ...)` ouvre un salon par carnet avec **présence des lecteurs** (`presence`) et **discussion en direct** (`chat`).

- **Authentification** : en-tête `Authorization: Bearer <token>` ou premier message `{ "type": "auth", "token": "<jwt>" }` après connexion (timeout court sur les carnets privés, jamais de jeton dans l'URL).
- **Droits** : mêmes règles de lecture que l'API (`canReadJourney`). Un visiteur anonyme peut suivre un carnet public en lecture seule ; l'envoi de messages `chat` exige un utilisateur authentifié.
- **Cycle de vie** : la mise à niveau passe par les middlewares globaux (`trustProxy`, `logger`, `rateLimiter`, `cors`), est refusée en `503` pendant `suspend()`, reste active après `changeAddress()`, et envoie une trame `close` (`1001`) à chaque client lors de `stop()`.
- **Limites** : un message de plus de 1 Mio (`maxPayloadBytes`), morceaux d'un message fragmenté compris, ferme la connexion avec le code `1009`. Un client qui ne referme pas sa connexion après la trame `close`, ou après le refus d'une mise à niveau, est coupé au bout de 2 s (`closeTimeoutMs`) : l'arrêt du serveur ne l'attend pas indéfiniment.

## Tests et couverture

Seul le framework est testé, comme le demande le sujet : 438 tests vitest, dans `packages/framework/test`, avec une **couverture de 100 %** des instructions, branches, fonctions et lignes.

- **Le seuil est bloquant** : `vitest.config.ts` fixe les quatre seuils à 100 %, et `npm test` échoue dès qu'une mesure passe en dessous. Tout le dossier `src` est mesuré, y compris un fichier qu'aucun test n'importe.
- **La CI le prouve à chaque PR** : elle ajoute un fichier non couvert et vérifie que `npm test` échoue.
- **Les tests sont isolés** : le registre de routes, les formats de réponse, la configuration et les fichiers téléversés sont remis à zéro entre les tests, et chaque test démarre son propre serveur sur un port libre. La base est simulée.
- **Un test vérifie que tout fichier de `src` est exporté** par `index.ts`, et nomme le fichier oublié.

```bash
npm test
```

## Sécurité

| Exigence | Mise en œuvre |
| --- | --- |
| En-têtes de sécurité | `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` sur toutes les réponses, configurables |
| CORS | Origines autorisées configurables, refus explicite (403) et préflight `OPTIONS` |
| Limite de débit | Fenêtre glissante par adresse IP (429 et `Retry-After`). Derrière un proxy, `TRUST_PROXY` lit la dernière adresse de `X-Forwarded-For`, celle écrite par le proxy |
| Taille du corps | `UPLOAD_MAX_BYTES` pour le JSON comme pour le multipart (413) |
| Validation | Toute entrée est validée et nettoyée avant d'atteindre la base ; les clés inconnues sont retirées |
| Injection SQL | Valeurs toujours en paramètres, identifiants vérifiés, tri limité à une liste blanche (testé dans `query-builder.test.ts`) |
| Mots de passe | bcrypt. Connexion à durée constante, même quand le compte n'existe pas (hash factice) |
| Jetons | JWT signé, avec expiration. 401 si le jeton est absent, expiré ou invalide ; 403 si le rôle ne suffit pas |
| Fichiers | Type vérifié par la signature des octets, pas par l'extension. Nom généré. Chemin forgé refusé (`..`, chemin absolu, octet nul). Images privées servies à leur seul lecteur autorisé |
| Fuites | En production, une erreur 500 renvoie un message générique, sans pile d'appels ni message du pilote de base |
| Secrets | Uniquement par variables d'environnement, aucun défaut. `.env` est exclu par `.gitignore` |

## Déploiement

### Ce que garantit la pile Docker

| Exigence | Mise en œuvre |
| --- | --- |
| Image de production | `Dockerfile` multi-étapes : bundle rolldown et dépendances de production seulement, **sans les sources TypeScript** |
| Conteneur non root | `USER node` |
| HTTPS sur un nom de domaine | Reverse proxy Caddy, certificat Let's Encrypt automatique |
| Base non exposée | Aucun port publié pour PostgreSQL ; mot de passe obligatoire, sans valeur par défaut |
| Persistance | Volumes nommés `pgdata` (base) et `uploads` (images) |
| Santé au démarrage | `HEALTHCHECK` de l'image sur `/v1/health`, qui vérifie aussi la base. `docker compose up --wait` échoue si la pile n'est pas saine |
| Arrêt gracieux | `SIGTERM` : le kernel laisse finir les requêtes en cours (10 s), puis ferme la base. Compose attend 15 s avant de forcer l'arrêt |
| Redémarrage | `restart: unless-stopped`, et un service systemd (`deploy/projet-api.service`) qui relance la pile au boot |

### Serveur vierge : avec le Caddy du projet

```bash
git clone https://github.com/ToxZeus/projet-node.js-ESGI-4IW-2026-2027.git /opt/projet-api
cd /opt/projet-api && cp .env.example .env
# Dans .env : NODE_ENV=production, POSTGRES_PASSWORD, JWT_SECRET,
#             COMPOSE_PROFILES=caddy et DOMAIN=api.exemple.fr (enregistrement DNS A vers le serveur)
docker compose up -d --build --wait

sudo cp deploy/projet-api.service /etc/systemd/system/      # adapter WorkingDirectory si besoin
sudo systemctl daemon-reload && sudo systemctl enable projet-api
```

Les ports 80 et 443 doivent être libres et ouverts : ils servent au certificat et au trafic HTTPS.

### Serveur qui a déjà un reverse proxy

C'est le cas de la production. Le serveur héberge d'autres sites derrière son propre Caddy, qui occupe déjà les ports 80 et 443.

1. Laisser `COMPOSE_PROFILES` vide dans `.env` : le Caddy du projet n'est pas lancé.
2. Copier `deploy/docker-compose.override.example.yml` à la racine sous le nom `docker-compose.override.yml`, puis y indiquer le réseau Docker du proxy existant. Compose lit ce fichier automatiquement, et il n'est pas versionné. L'API rejoint ce réseau sous l'alias `projet-api`.
3. `docker compose up -d --build --wait`.
4. Dans la configuration du proxy existant, sans `encode`, puisque l'API compresse déjà ses réponses :

   ```caddyfile
   api.exemple.fr {
       reverse_proxy projet-api:3000
   }
   ```

### Premier administrateur

Aucune route ne permet de devenir admin, c'est voulu. Après s'être inscrit, on promeut le compte en SQL, puis on se reconnecte pour obtenir un jeton qui porte le nouveau rôle :

```bash
docker compose exec db psql -U projet -d projet -c "UPDATE users SET role = 'admin' WHERE email = 'moi@exemple.fr'"
```

### Mises à jour et migrations

```bash
cd /opt/projet-api && git pull --ff-only && docker compose up -d --build --wait
```

PostgreSQL n'exécute les fichiers de `apps/api/migrations` qu'à la **création** du volume de la base. Une migration ajoutée ensuite s'applique à la main :

```bash
docker compose exec -T db psql -U projet -d projet < apps/api/migrations/007_exemple.sql
```

### Déploiement automatique

En production, chaque merge sur `main` est déployé automatiquement (`.github/workflows/deploy.yml`) :

1. La CI doit réussir.
2. Le workflow se connecte en SSH avec une clé dédiée. Sur le serveur, cette clé est déclarée avec `command="sh /opt/projet-api/deploy/deploy.sh",restrict` : elle ne peut lancer **que** ce script, qui n'accepte que trois actions :
   - `deploy` : `git pull`, puis `docker compose up --build --wait` ;
   - `status` : version en ligne, état des conteneurs et santé ;
   - `logs` : derniers logs de l'API, avec les adresses IP et les navigateurs masqués, car les journaux d'un dépôt public sont publics.
3. Les trois actions se lancent aussi à la main, depuis l'onglet Actions (workflow « Déploiement »).

**Garde-fou** : le déploiement automatique ne met en ligne que des changements de code (`apps/`, `packages/`, documentation, `package.json`…). Si `main` modifie l'infrastructure (`docker-compose.yml`, `Dockerfile`, `deploy/`…), il refuse, car ces fichiers décident de ce que Docker lance sur le serveur. Le responsable du serveur relit alors le changement et déploie lui-même.

Secrets du dépôt : `DEPLOY_SSH_KEY`, `DEPLOY_HOST`, `DEPLOY_USER`, et `DEPLOY_KNOWN_HOSTS` (empreinte du serveur, vérifiée strictement).

## Choix techniques et limites connues

- **Aucune directive de suppression d'erreur** (`@ts-expect-error`, `@ts-ignore`) ni aucun type `any` dans le projet. Les données extérieures (corps, résultats de base, configuration) sont typées `unknown` et vérifiées ; les erreurs sont vérifiées avant usage (`instanceof`, `in`).
- **Routeur en arbre** : les segments statiques sont essayés avant les dynamiques. Entre deux routes dynamiques au même niveau, la première déclarée l'emporte : on déclare donc les routes avec extension (`{slug}.json`) avant les autres.
- **API sans état** : pas de liste de révocation des jetons. La déconnexion consiste à abandonner le jeton, et un changement de rôle s'applique au jeton suivant.
- **Positions des étapes** : une contrainte `UNIQUE (journey_id, position) DEFERRABLE INITIALLY DEFERRED` permet d'échanger des positions dans une transaction. Chaque modification verrouille le carnet (`UPDATE … WHERE author_id`), ce qui vérifie aussi le propriétaire.
- **Dates des étapes** : une colonne `DATE` est renvoyée au format `AAAA-MM-JJ`, sans conversion de fuseau horaire.
- **Migrations** : de simples fichiers SQL, joués à la création de la base, puis appliqués à la main (voir [Mises à jour et migrations](#mises-à-jour-et-migrations)).
- **Limite de débit en mémoire** : elle est propre à chaque processus, ce qui suffit pour une seule instance de l'API.

## Dépendances

Seules les dépendances autorisées par le sujet sont utilisées :

| Paquet | Usage |
| --- | --- |
| `typescript`, `@types/node` | Langage et types de Node.js |
| `tsx` | Exécution du TypeScript en développement (`npm run dev`) |
| `rolldown` | Bundle de production |
| `vitest` | Tests |
| `pg`, `@types/pg` | Accès à PostgreSQL |
| `bcryptjs` | Hachage des mots de passe (fournit ses propres types) |
| `jsonwebtoken`, `@types/jsonwebtoken` | Jetons signés |

**`@vitest/coverage-v8`** : vitest ne mesure pas la couverture lui-même. Il délègue cette mesure à un fournisseur, livré à part sous le nom `@vitest/coverage-v8`, que vitest réclame dès qu'on lance `vitest run --coverage`. Ce paquet fait partie de l'outillage de vitest (même dépôt, même numéro de version), et il est indispensable pour respecter l'exigence d'une couverture de 100 % bloquante. Il ne sert qu'en développement, et n'est pas présent dans l'image de production.
