# hookly

[![CI](https://github.com/kushshah1554/hookly/actions/workflows/ci.yml/badge.svg)](https://github.com/kushshah1554/hookly/actions/workflows/ci.yml)

## Dashboard

```bash
docker compose up -d   # API on :3000
pnpm dashboard         # http://localhost:5173 (proxies /api to the API; set API_URL to change)
```

Sign up with an app name, email and password; the app's API key is shown once right after. Run
`pnpm --filter @hookly/db migrate:deploy` first if your database predates accounts.
Pages: Overview (success rate, deliveries per hour), Events (filterable, with each delivery's attempt
timeline), Endpoints (create, edit, disable, send a test event), Failed deliveries, and API key
(rotate it if you lose it; only a signed-in session can rotate, not the key itself).

**Security note:** the dashboard session token (7 days, stored hashed server-side) lives in
`localStorage`. A real product would use an httpOnly cookie, rate-limit sign-in, and add roles/SSO.

## Infrastructure (Terraform)

Modules live in `infra/terraform/modules` (network, queues, storage, registry, database, compute, monitoring, iam). Two environments call them, and only their provider blocks differ:

- `envs/local`: just the queue, DLQ and bucket, in Floci. Run `terraform init && terraform apply` there while Floci is running. The resource names match `.env.example`, so the apps need no changes. (`docker compose up` also creates them with `apps/api/scripts/init-aws.ts`, so the stack runs without Terraform installed.)
- `envs/aws`: everything, in `ap-south-1`. It gets applied in Week 4.

State files stay local and are git-ignored, because they contain secrets such as the generated database password.
