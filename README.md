# hookly

[![CI](https://github.com/kushshah1554/hookly/actions/workflows/ci.yml/badge.svg)](https://github.com/kushshah1554/hookly/actions/workflows/ci.yml)

## Dashboard

```bash
docker compose up -d   # API on :3000
pnpm dashboard         # http://localhost:5173 (proxies /api to the API; set API_URL to change)
```

Sign in with your app's API key (`pnpm --filter @hookly/db exec prisma db seed` prints a fresh one).
Pages: Overview (success rate, deliveries per hour), Events (filterable, with each delivery's attempt
timeline), Endpoints (create, edit, disable, send a test event), and Failed deliveries.

**Security note:** signing in with the API key, which the browser keeps in `localStorage`, is a
portfolio shortcut. A real product would have user accounts (with roles and SSO), an httpOnly session
cookie, and per-user audit trails, so a leaked browser session doesn't expose a key with full API access.

## Infrastructure (Terraform)

Modules live in `infra/terraform/modules` (network, queues, storage, registry, database, compute, monitoring, iam). Two environments call them, and only their provider blocks differ:

- `envs/local`: just the queue, DLQ and bucket, in Floci. Run `terraform init && terraform apply` there while Floci is running. The resource names match `.env.example`, so the apps need no changes. (`docker compose up` also creates them with `apps/api/scripts/init-aws.ts`, so the stack runs without Terraform installed.)
- `envs/aws`: everything, in `ap-south-1`. It gets applied in Week 4.

State files stay local and are git-ignored, because they contain secrets such as the generated database password.
