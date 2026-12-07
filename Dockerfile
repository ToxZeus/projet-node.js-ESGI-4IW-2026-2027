# syntax=docker/dockerfile:1

# 1. Build : toutes les dépendances, puis bundle rolldown de l'API (framework inclus) dans apps/api/dist/main.js.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
COPY packages/framework/package.json packages/framework/
COPY apps/api/package.json apps/api/
RUN npm ci --ignore-scripts
COPY packages/framework/tsconfig.json packages/framework/
COPY packages/framework/src packages/framework/src
COPY apps/api/tsconfig.json apps/api/rolldown.config.ts apps/api/
COPY apps/api/src apps/api/src
RUN npm run build

# 2. Dépendances de production : seulement celles laissées hors du bundle (pg, bcryptjs, jsonwebtoken).
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/framework/package.json packages/framework/
COPY apps/api/package.json apps/api/
# Les liens des workspaces (@projet/*) pointeraient vers des sources absentes de l'image : on les retire.
RUN npm ci --omit=dev --ignore-scripts && rm -rf node_modules/@projet

# 3. Image finale : le bundle et ses dépendances, sans aucune source TypeScript.
# Le fichier .map n'est pas copié : il embarque le contenu des sources.
FROM node:24-alpine AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    UPLOAD_DIR=/app/uploads
WORKDIR /app
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/apps/api/dist/main.js ./dist/main.js
RUN mkdir -p /app/uploads && chown node:node /app/uploads

# Utilisateur non-root fourni par l'image node.
USER node
EXPOSE 3000

# Santé : l'API répond et la base est joignable (route /v1/health du kernel).
HEALTHCHECK --interval=10s --timeout=6s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/v1/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

# node reçoit directement SIGTERM (docker stop) : le kernel termine les requêtes en cours puis ferme la base.
CMD ["node", "dist/main.js"]
