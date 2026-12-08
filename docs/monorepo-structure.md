# Project structure: a pnpm workspaces monorepo

## The name

This project is a **monorepo** built with **pnpm workspaces**. You will also hear it called a
**"multi-package repository"**, or the **"apps + packages" layout** (the one Turborepo and Nx made
popular).

- **Monorepo**: many projects live in one Git repository.
- **Workspace**: each folder that has its own `package.json` is a separate package, and the package
  manager (pnpm here) links them together.

A regular single-`package.json` project is called a **single-package repo** (sometimes a "polyrepo"
when every service gets its own Git repo).

## The layout

```
hookly/
├── package.json            ← root: shared dev tools (typescript, eslint, vitest, prettier) and scripts
├── pnpm-workspace.yaml     ← lists which folders are packages
├── pnpm-lock.yaml          ← ONE lockfile for the whole repo
├── tsconfig.json           ← one TypeScript config for typechecking everything (except dashboard)
│
├── apps/                   ← things you RUN (each one is deployed or started on its own)
│   ├── api/                  @hookly/api            Express HTTP API
│   ├── worker/               @hookly/worker         SQS consumer that delivers webhooks
│   ├── mock-receiver/        @hookly/mock-receiver  fake webhook target for testing
│   └── dashboard/            @hookly/dashboard      React + Vite frontend (has its own tsconfig)
│
└── packages/               ← code that apps IMPORT (libraries, never run by themselves)
    ├── shared/               @hookly/shared  zod schemas, signing, API keys, SSRF check, logger
    └── db/                   @hookly/db      Prisma schema, migrations and client
```

Rule of thumb: **`apps/` depend on `packages/`, never the other way around.** `packages/db` may use
`packages/shared`, but nothing in `packages/` imports from `apps/`.

`pnpm-workspace.yaml` is what turns these folders into packages:

```yaml
packages:
  - apps/*
  - packages/*
```

## Why several package.json files?

Each `package.json` says what **that one package** needs and how to run it.

1. **Each app gets only its own dependencies.** The worker never needs `express`, and the API never
   needs `react`. Look at the files:
   - `apps/api` → `express`, `@aws-sdk/client-sqs`, `@aws-sdk/client-s3`, `zod`
   - `apps/worker` → `@aws-sdk/client-sqs` only
   - `apps/dashboard` → `react`, `vite`, `tailwindcss`, ... (browser-only things)
   - `packages/shared` → `zod`, `pino`

2. **Smaller Docker images.** The `Dockerfile` builds one image per app and installs only what that
   app needs:
   ```dockerfile
   RUN pnpm install --frozen-lockfile --prod --filter "@hookly/${APP}..."
   ```
   `--filter "@hookly/worker..."` means "the worker plus every workspace package it depends on", so the
   worker image never contains express or React.

3. **Share code without publishing it to npm.** The API and the worker must agree on the delivery
   message format, the signing header, and so on. That code lives once in `@hookly/shared` and both
   import it. Without a monorepo you would copy-paste it or publish a private npm package.

4. **Each package has its own scripts.** `apps/api` has `dev`, `start`, `init:aws`; `packages/db` has
   `migrate`, `seed`, `studio`. You run them per package (see below).

5. **One repo, one lockfile, one PR.** A change to a shared schema plus the API and worker code that
   use it goes in one commit, and the CI checks everything together.

The **root** `package.json` is different: it is `"private": true`, is never deployed, and holds the
tools used across the whole repo (TypeScript, ESLint, Prettier, Vitest) and repo-wide scripts
(`pnpm check`, `pnpm test`, `pnpm typecheck`).

## How they import each other

### 1. Each library gives itself a name and an entry point

`packages/shared/package.json`:

```json
{
  "name": "@hookly/shared",
  "private": true,
  "exports": { ".": "./src/index.ts" }
}
```

- `name` is the import name. The `@hookly/` prefix is just a "scope" to group the packages.
- `exports` says which file you get when you `import '@hookly/shared'`. Here it points straight at
  the TypeScript source (no build step; `tsx` and Vite run `.ts` directly).
- `private: true` stops it from ever being published to npm by accident.

`packages/shared/src/index.ts` re-exports everything public:

```ts
export * from './apiKey.js';
export * from './schemas.js';
export * from './signature.js';
export * from './ssrf.js';
export * from './logger.js';
```

### 2. Each app declares the library as a dependency

`apps/worker/package.json`:

```json
"dependencies": {
  "@hookly/db": "workspace:*",
  "@hookly/shared": "workspace:*"
}
```

`workspace:*` means "don't download this from npm, use the package with this name from this repo".

### 3. pnpm links them with symlinks

When you run `pnpm install` at the root, pnpm creates links inside each app's `node_modules`:

```
apps/api/node_modules/@hookly/db     -> ../../../../packages/db
apps/api/node_modules/@hookly/shared -> ../../../../packages/shared
```

So for Node, TypeScript and Vite, `@hookly/shared` looks like any normal installed package, but it
is really your live source folder. Edit `packages/shared/src/...` and the API sees the change right
away; nothing to rebuild or reinstall.

### 4. The app imports it like any npm package

`apps/worker/src/deliver.ts`:

```ts
import type { PrismaClient } from '@hookly/db';
import { logger } from '@hookly/shared';
```

No `../../../packages/shared/src/logger` paths.

## The dependency graph

```
            @hookly/shared
             ▲    ▲     ▲
             │    │     │
      @hookly/db  │     │
        ▲    ▲    │     │
        │    │    │     │
  @hookly/api  @hookly/worker   @hookly/mock-receiver
```

(`@hookly/dashboard` talks to the API over HTTP and imports no workspace packages.)

## Everyday commands

| What                                    | Command                                   |
| --------------------------------------- | ----------------------------------------- |
| Install everything (run at the root)    | `pnpm install`                            |
| Add a dependency to one package         | `pnpm --filter @hookly/api add express`   |
| Add a dev tool for the whole repo       | `pnpm add -D -w <pkg>` (`-w` = root)      |
| Run a script in one package             | `pnpm --filter @hookly/api dev`           |
| Run a script in every package that has it | `pnpm -r dev`                           |
| Run a DB migration                      | `pnpm --filter @hookly/db migrate`        |
| Repo-wide checks (typecheck, lint, test) | `pnpm check`                             |

Always run `pnpm install` from the **root**. There is one `node_modules` store and one
`pnpm-lock.yaml` for the whole repo, even though there are many `package.json` files.

## Single repo vs this monorepo

|                        | One package.json             | This monorepo                                  |
| ---------------------- | ---------------------------- | ---------------------------------------------- |
| Dependencies           | everything in one list       | each app lists only what it uses               |
| Shared code            | plain relative imports       | a named package (`@hookly/shared`)             |
| Deploy                 | one thing                    | each app built and deployed on its own         |
| Docker image           | contains all deps            | only that app's deps                           |
| Lockfile / Git repo    | one                          | still one                                      |
| Setup cost             | lowest                       | a bit more config (`pnpm-workspace.yaml`)      |

Use a monorepo when you have **several things to run that share code** (here: API, worker, mock
receiver, dashboard). For a single app, one `package.json` is simpler.
