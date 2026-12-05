# One Dockerfile, one image per app: docker build --build-arg APP=api|worker|mock-receiver .
# Stage 1 installs production dependencies with pnpm; stage 2 keeps only /app (no pnpm, no package store).
ARG APP=api

FROM node:24-slim AS base
# Prisma's migration engine needs OpenSSL.
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS build
ARG APP
RUN corepack enable
# Manifests first so the dependency layer is cached until they change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/mock-receiver/package.json apps/mock-receiver/
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/prisma.config.ts packages/db/
COPY packages/db/prisma packages/db/prisma
# Only this app and the workspace packages it uses; postinstall generates the Prisma client.
RUN pnpm install --frozen-lockfile --prod --filter "@hookly/${APP}..."
COPY packages packages
COPY apps/${APP} apps/${APP}

FROM base
ARG APP
ENV NODE_ENV=production
# Files stay owned by root: the app runs as `node` and can't modify its own code.
COPY --from=build /app /app
USER node
WORKDIR /app/apps/${APP}
# shortcut: runs TypeScript through tsx instead of a compiled build; add a build step if startup time matters.
CMD ["node_modules/.bin/tsx", "src/index.ts"]
