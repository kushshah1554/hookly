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
