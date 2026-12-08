# Dashboard authentication

How sign-up, sign-in, and API keys work in Hookly.

## Summary: session-based, token in a header (no cookies)

- **Session-based.** Every sign-in creates a row in the `sessions` table. The server checks that row on every request, so a session can be ended at any time (sign out deletes it).
- **Not a JWT.** The token is a random string with no data inside it. It means nothing without the database row.
- **Not a cookie.** The dashboard keeps the token in `localStorage` and sends it as `Authorization: Bearer hks_…`. The API never sets a cookie.

So it's session auth with a bearer token, the same way API keys are sent.

## The two credentials

|                         | API key                            | Session token                        |
| ----------------------- | ---------------------------------- | ------------------------------------ |
| Looks like              | `hk_` + 43 chars                   | `hks_` + 43 chars                    |
| Who uses it             | Your backend, to publish events    | The dashboard, after sign-in         |
| Where it's created      | Sign-up, or the Rotate button      | Sign-up and sign-in                  |
| Lifetime                | Until rotated                      | 7 days, or until sign out            |
| Stored on the server as | SHA-256 hash (`apps.api_key_hash`) | SHA-256 hash (`sessions.token_hash`) |
| Can rotate the API key  | No                                 | Yes                                  |

Both are sent the same way: `Authorization: Bearer <token>`. The middleware tells them apart by the prefix.

## Database (`packages/db/prisma/schema.prisma`)

Each `App` is also the account. There's no separate users table: one email and password per app.

```
apps
  email          unique, nullable (apps made before accounts have none)
  password_hash  "salt:hash", scrypt
  api_key_hash   sha256 of the API key
  api_key_prefix first 8 chars, to find the row quickly

sessions
  app_id      -> apps.id (deleted with the app)
  token_hash  sha256 of the session token, unique
  expires_at  now + 7 days (the TTL; indexed)
```

Migration: `packages/db/prisma/migrations/20261208120000_accounts/`.

## Passwords (`apps/api/src/auth.ts`)

- Hashed with **scrypt** from Node's built-in `node:crypto`, so there's no bcrypt or argon2 dependency.
- Each password gets a random 16-byte salt. The stored value is `salt:hash`, both in hex.
- Checked with `timingSafeEqual`, so the check takes the same time whether the guess is close or not.
- The plain password is never stored or logged.

## Flows

### Sign up: `POST /auth/signup` `{ name, email, password }`

1. The body is validated with zod: name 1–100 chars, a valid email (trimmed and lowercased), password 8–200 chars.
2. If the email is already taken, the server answers `409 email_taken`.
3. It generates an API key and stores only its hash and prefix.
4. It hashes the password and creates the app.
5. It creates a session.
6. It returns `201 { token, apiKey }`. This is the only time the full API key leaves the server.

The dashboard saves `token` and goes to `/api-key`, passing `apiKey` in the router state. The page shows the key once, then clears that state, so Back or reload won't show it again.

### Sign in: `POST /auth/login` `{ email, password }`

1. It looks up the app by email and checks the password.
2. A wrong email or a wrong password gives the same answer, `401 invalid_credentials`, so the error doesn't say which part was wrong.
3. On success it creates a session and returns `{ token }`.

### Every other request: `requireApiKey` middleware (`apps/api/src/auth.ts`)

```
Authorization: Bearer <token>
  starts with "hks_"  -> find the session by sha256(token); reject if missing; if expired, delete the row and reject
  starts with "hk_"   -> find apps by key prefix, then compare sha256(key) in constant time
  otherwise           -> 401 invalid_api_key
```

On success it sets `res.locals.app`. For a session it also sets `res.locals.sessionId`, which is how a route knows the request came from the dashboard rather than an API key.

### Expired sessions

Postgres has no row TTL, so `expires_at` is the TTL and the API removes expired rows itself:

- **On use:** an expired token is rejected and its row deleted in the same request.
- **Every 30 s:** the API's sweeper (`apps/api/src/sweeper.ts`) also runs `deleteExpiredSessions`, which removes every row with `expires_at <= now`. That covers tokens nobody sends again.

### Sign out: `POST /me/logout`

Deletes the session row, so the token stops working right away. The dashboard also clears `localStorage`.

### Rotate API key: `POST /me/api-key/rotate`

- **Sessions only.** If the request used an API key, the server answers `403 session_required`. Otherwise anyone holding a leaked key could rotate it and lock the owner out.
- It generates a new key and overwrites the hash and prefix. The old key fails at once.
- It returns the new key a single time. The dashboard shows it the same way as after sign-up.

## Routes

| Route                      | Auth           | Purpose                     |
| -------------------------- | -------------- | --------------------------- |
| `POST /auth/signup`        | none           | Create app + account        |
| `POST /auth/login`         | none           | Get a session token         |
| `GET /me`                  | key or session | App name, email, key prefix |
| `POST /me/logout`          | session        | End this session            |
| `POST /me/api-key/rotate`  | session only   | New API key, shown once     |
| `/endpoints`, `/events`, … | key or session | Unchanged                   |

The `/auth` router is mounted **before** the auth middleware in `apps/api/src/app.ts`. Every route after the middleware needs a token.

## Dashboard side

- `lib/api.ts`: `getToken`, `setToken` and `clearToken` (the `localStorage` key is `hookly.session`). Every `api()` call sends the token. A `401` clears it and sends you to `/login`.
- `main.tsx`: `RequireSession` sends you to `/login` when there's no token.
- `pages/Login.tsx`: one form that switches between sign-in and sign-up.
- `pages/ApiKey.tsx`: shows the key prefix and the one-time reveal, plus a Rotate button with a confirmation dialog.
- `components/Layout.tsx`: the "API key" tab, and a Sign out button that calls `/me/logout`.

## Why not cookies or a JWT?

- **Not a cookie:** the API already took `Bearer` tokens, so sending the session the same way meant one auth path and no CSRF protection to build. The cost: anything that can run JavaScript on the dashboard page (an XSS bug) can read the token from `localStorage`. An httpOnly cookie would block that.
- **Not a JWT:** a JWT can't be revoked before it expires unless you add a deny-list, which brings the database lookup back anyway. A session row can be deleted at any time and needs no signing secret.

## Known gaps

- No rate limit on sign-in or sign-up, so password guessing isn't slowed down.
- Sign-up says when an email is taken, so anyone can check whether an account exists.
- One login per app: no team members, roles, password reset, or email verification.
- Apps created before accounts (for example, the seeded Demo App) have no email and can't sign in. Sign up a new app instead.
