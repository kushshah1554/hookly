# Design decisions

Why Hookly is built the way it is. One paragraph per decision: what, why, and what it costs.

## Week 1: Foundation

### PostgreSQL is the source of truth; save first, enqueue second

`POST /events` writes the event and its deliveries in one transaction, and only after the commit sends SQS messages. If I enqueued first and the database write then failed, the worker would deliver an event that does not exist. If the commit succeeds but the SQS send fails (network blip, process crash), the deliveries simply stay `pending`, and a sweeper re-enqueues anything `pending` for over 60 seconds. This is a simplified transactional outbox: the deliveries table _is_ the outbox, and the sweeper is the relay. The cost is up to ~90 seconds of extra latency in the failure case, and the possibility of a duplicate message, which at-least-once delivery already accepts.

### One SQS message per delivery, carrying only the delivery ID

An event fanned out to three endpoints becomes three messages, not one. Each delivery then retries, backs off, and dead-letters on its own, so one broken endpoint never delays or blocks the healthy ones. The message body is just `{ deliveryId }`; the worker loads the event, endpoint, and secret from PostgreSQL. That keeps messages tiny (far below SQS's 256 KB limit whatever the payload size), keeps secrets out of the queue, and means a message can never carry stale data, such as an endpoint URL that has since changed.

### Idempotency via a unique constraint, not a "check then insert"

Every publish needs an `Idempotency-Key` header, and `events` has a unique constraint on `(app_id, idempotency_key)`. A repeat request hits the constraint, and the API returns the original event's ID instead of creating a new one. Checking "does this key exist?" before inserting would race: two simultaneous retries would both see "no" and both insert. Letting the database enforce uniqueness and catching the violation (Prisma `P2002`) is correct under concurrency; I tested five parallel requests with one key and got exactly one event. Tradeoff: reusing a key with a _different_ body silently returns the original event. Stripe returns an error in that case; I may add that later.

### `202 Accepted`, not `201 Created` or `200 OK`

The API has saved the event, but delivery happens later in the worker, maybe minutes later if receivers are failing. `202` says exactly that: "accepted for processing, not done yet". `201` or `200` would imply the webhooks were already sent. The response carries the event ID so the caller can look up delivery status later.

### Failures after the commit don't fail the request

Once the transaction commits, the event exists, so the API returns `202` even if the SQS send or the S3 archive then fails; it logs the error instead. Returning `500` would make the caller retry, and the retry would only hit the idempotency key anyway. Unsent deliveries are recovered by the sweeper. A failed S3 archive is currently only logged (it is a copy of data that is already in PostgreSQL); if the archive ever becomes something the system relies on, it needs a retry too.

### Status moves only forward: `pending → queued` is conditional

After sending messages, the API marks deliveries `queued` with `WHERE status = 'pending'`. The worker can pick up a message within milliseconds of the send, so it might already have marked the delivery `succeeded` before the API's update runs. An unconditional update would move it backwards. Every status write should only ever move a delivery forward.

### The sweeper may run on several instances at once

The sweeper runs inside each API process every 30 seconds, without a lock. With two API instances, both may re-enqueue the same stuck delivery, producing a duplicate message. I accepted that instead of adding `SELECT … FOR UPDATE SKIP LOCKED` or a leader election, because duplicates are already possible (SQS itself is at-least-once) and the worker must handle them regardless. Sweeps never overlap within one process, and each sweep handles at most 500 rows, so a backlog can't produce one giant query.

### API keys: random, SHA-256 hashed, looked up by prefix, compared in constant time

Keys are `hk_` plus 32 random bytes (base64url), shown once at creation. The database stores only a SHA-256 hash, so a leaked database does not leak usable keys. SHA-256 is fine here, unlike for passwords, because the key has 256 bits of randomness: there is nothing to brute-force or guess, and slow hashes like bcrypt exist to protect _low_-entropy secrets. The first 8 characters are stored as a prefix so authentication is one indexed lookup instead of hashing against every app. The prefix is not unique, so every matching row is checked. The hash comparison uses `crypto.timingSafeEqual`, so response time does not reveal how many bytes matched.

### Endpoint signing secrets are stored in plain text

Unlike API keys, `whsec_…` secrets can't be hashed: the worker needs the raw value to compute each HMAC signature. So they're stored as-is, returned only on create and on a single-endpoint `GET`, and never put in queue messages or list responses. The next step up would be encrypting them at rest with AWS KMS, so a database dump alone isn't enough to forge webhooks.

### SSRF protection: resolve the host and block private ranges

Without a check, a customer could register `http://169.254.169.254/` (the AWS metadata service) or `http://10.0.0.5/`, and Hookly would make requests into its own network for them. Endpoint URLs are resolved with DNS, and every resulting address is checked against private, loopback, link-local, CGNAT, multicast, and reserved ranges (IPv4 and IPv6, including IPv4-mapped IPv6). Checking the hostname text isn't enough, because `0x7f000001` and `evil.example.com → 127.0.0.1` both reach localhost. HTTPS is required in production. Known gap: the check runs when the URL is saved, so a domain can later be re-pointed at an internal address (DNS rebinding); the worker must check again right before sending.

### Database constraints that encode the rules

`deliveries` has a unique `(event_id, endpoint_id)`, so the database itself guarantees "one delivery per event × endpoint", even if application code has a bug. `delivery_attempts` deliberately has _no_ unique `(delivery_id, attempt_no)`: with at-least-once delivery, the worker can process the same message twice, and a duplicate attempt row is better than a crashed worker. There's an index on `(status, created_at)` for the sweeper's query. Deleting an app or endpoint cascades to its events, deliveries, and attempts; that's simple, but it destroys delivery history, so disabling an endpoint is the better default for users.

### Monorepo with shared packages

API, worker, dashboard, and mock receiver live in one pnpm workspace. Code both API and worker need lives in `packages/shared` (Zod schemas, API key and SSRF helpers, the queue message type) and `packages/db` (Prisma schema and client). There's one version of each rule: the worker will reuse the exact SSRF check the API uses. One repo also means one CI pipeline and atomic changes across services.

### Local AWS with Floci, pinned and persistent

Weeks 1–3 run against Floci, a free open-source AWS emulator, so development costs nothing and the AWS free-tier clock doesn't start until Week 4. The image is pinned (`floci/floci:2.5.0`, not `latest`) so the emulator can't change underneath me, and its state is kept in a Docker volume so queues and buckets survive restarts. The AWS SDK reads `AWS_ENDPOINT_URL`: set locally, unset in production, with no code differences. Floci is still an emulator: IAM, VPC networking, and quotas only get truly tested on real AWS.

### Integration tests hit real PostgreSQL and Floci, not mocks

The bugs that matter here (unique-constraint races, transactions, what SQS actually receives) live at the boundaries, and mocks would hide exactly those. Integration tests run against a separate `hookly_test` database, migrated automatically, and each run gets its own throwaway SQS queue. Setup refuses to run if the test database URL equals the dev one, because the tests truncate every table. Fast unit tests (`pnpm test`) need no Docker; integration tests are `pnpm test:integration`.

### One image, three jobs in docker compose

`docker compose up` runs the same API image three ways: `init-aws` creates the queues and bucket, `migrate` applies Prisma migrations, and only when both finish does `api` start. Migrations run as a separate one-off job, not on API startup, because several API instances starting at once would race to migrate the same database; Week 4 does the same thing as a one-off ECS task. The API handles `SIGTERM` (which Docker and ECS send on stop) by finishing in-flight requests and closing the database pool before exiting. One Floci-specific catch: its queue URLs say `localhost`, which inside a container is the container itself, so the SQS client is told to always use the configured endpoint (`useQueueUrlAsEndpoint: false`) while running locally.
