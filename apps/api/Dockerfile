# Build from the repo root: docker build -f apps/api/Dockerfile .
FROM node:24-slim
WORKDIR /app
# Prisma's migration engine needs OpenSSL.
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable

# Manifests first so the dependency layer is cached until they change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/prisma.config.ts packages/db/
COPY packages/db/prisma packages/db/prisma
RUN pnpm install --frozen-lockfile --filter @hookly/api...

COPY packages packages
COPY apps/api apps/api

USER node
WORKDIR /app/apps/api
EXPOSE 3000
# shortcut: runs TypeScript through tsx instead of a compiled build; add a build step if startup time matters.
CMD ["node_modules/.bin/tsx", "src/index.ts"]
