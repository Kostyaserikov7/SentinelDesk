FROM node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS base
WORKDIR /app
RUN chown node:node /app

FROM base AS build
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --chown=node:node package.json package-lock.json tsconfig.json prisma.config.ts .npmrc ./
USER node
RUN npm ci --ignore-scripts
COPY --chown=node:node backend ./backend
RUN npm run build
CMD ["npm", "run", "migrate"]

FROM base AS runtime-dependencies
COPY --chown=node:node package.json package-lock.json .npmrc ./
USER node
RUN npm ci --omit=dev --ignore-scripts

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=runtime-dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/node_modules/.prisma/client ./node_modules/.prisma/client
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json .npmrc ./
COPY --chown=node:node ops/health.mjs ./ops/health.mjs
COPY --chown=node:node ops/provision-db.mjs ./ops/provision-db.mjs
USER node
RUN node -e "require('argon2'); require('@prisma/client')"
CMD ["node", "dist/backend/src/server.js"]
