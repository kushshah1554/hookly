# One image for the API, worker, and mock receiver; compose picks the app with working_dir + command.
# Build from the repo root: docker build .
FROM node:24-slim
WORKDIR /app
# Prisma's migration engine needs OpenSSL.
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable

# Manifests first so the dependency layer is cached until they change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/mock-receiver/package.json apps/mock-receiver/
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/prisma.config.ts packages/db/
COPY packages/db/prisma packages/db/prisma
RUN pnpm install --frozen-lockfile \
  --filter @hookly/api... --filter @hookly/worker... --filter @hookly/mock-receiver...

COPY packages packages
COPY apps/api apps/api
COPY apps/worker apps/worker
COPY apps/mock-receiver apps/mock-receiver

USER node
WORKDIR /app/apps/api
EXPOSE 3000
# shortcut: runs TypeScript through tsx instead of a compiled build; add a build step if startup time matters.
CMD ["node_modules/.bin/tsx", "src/index.ts"]
