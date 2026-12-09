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

Unlike API keys, `whsec_…` secrets can't be hashed: the worker needs the raw value to compute each HMAC signature. So they're stored as-is, returned only on create, on a single-endpoint `GET`, and by `POST /endpoints/:id/rotate-secret`, and never put in queue messages or list responses. Rotation replaces the secret at once with no overlap window: deliveries the receiver rejects while it switches are retried, so none are lost. Signing with old and new together for a while (receivers already accept several `v1=` values) is the upgrade if a receiver can't tolerate those 401s. The next step up would be encrypting them at rest with AWS KMS, so a database dump alone isn't enough to forge webhooks.

### SSRF protection: resolve the host and block private ranges

Without a check, a customer could register `http://169.254.169.254/` (the AWS metadata service) or `http://10.0.0.5/`, and Hookly would make requests into its own network for them. Endpoint URLs are resolved with DNS, and every resulting address is checked against private, loopback, link-local, CGNAT, multicast, and reserved ranges (IPv4 and IPv6, including IPv4-mapped IPv6). Checking the hostname text isn't enough, because `0x7f000001` and `evil.example.com → 127.0.0.1` both reach localhost. HTTPS is required in production. The check runs twice: when the URL is saved, and again in the worker right before every send, because a domain can be re-pointed at an internal address after it was saved (DNS rebinding). Remaining gap: `fetch` resolves DNS once more after the worker's check, so a rebind within those milliseconds still slips through; closing it means connecting to the already-checked IP, which is a custom HTTP agent I haven't needed yet.

### Database constraints that encode the rules

`deliveries` has a unique `(event_id, endpoint_id)`, so the database itself guarantees "one delivery per event × endpoint", even if application code has a bug. `delivery_attempts` deliberately has _no_ unique `(delivery_id, attempt_no)`: with at-least-once delivery, the worker can process the same message twice, and a duplicate attempt row is better than a crashed worker. There's an index on `(status, created_at)` for the sweeper's query. Deleting an app or endpoint cascades to its events, deliveries, and attempts; that's simple, but it destroys delivery history, so disabling an endpoint is the better default for users.

### Monorepo with shared packages

API, worker, dashboard, and mock receiver live in one pnpm workspace. Code both API and worker need lives in `packages/shared` (Zod schemas, API key and SSRF helpers, the queue message type) and `packages/db` (Prisma schema and client). There's one version of each rule: the worker will reuse the exact SSRF check the API uses. One repo also means one CI pipeline and atomic changes across services.

### Local AWS with Floci, pinned and persistent

Weeks 1–3 run against Floci, a free open-source AWS emulator, so development costs nothing and the AWS free-tier clock doesn't start until Week 4. The image is pinned (`floci/floci:2.5.0`, not `latest`) so the emulator can't change underneath me, and its state is kept in a Docker volume so queues and buckets survive restarts. The AWS SDK reads `AWS_ENDPOINT_URL`: set locally, unset in production, with no code differences. Floci is still an emulator: IAM, VPC networking, and quotas only get truly tested on real AWS.

### Integration tests hit real PostgreSQL and Floci, not mocks

The bugs that matter here (unique-constraint races, transactions, what SQS actually receives) live at the boundaries, and mocks would hide exactly those. Integration tests run against a separate `hookly_test` database, migrated automatically, and each run gets its own throwaway SQS queue. Setup refuses to run if the test database URL equals the dev one, because the tests truncate every table. Fast unit tests (`pnpm test`) need no Docker; integration tests are `pnpm test:integration`.

### One Dockerfile, one image per app, several jobs in docker compose

The root `Dockerfile` builds a separate image per app (`--build-arg APP=api|worker|mock-receiver`), each with only that app's production dependencies. It has two stages: the first installs with pnpm, the second copies only `/app`, so the final image has no pnpm and no package store. That roughly halved the image (1.64 GB to about 840 MB for the API and worker, 376 MB for the mock receiver). Files stay owned by root and the app runs as the unprivileged `node` user, so a compromised process can't rewrite its own code. The Prisma CLI is a runtime dependency because migrations run from the API image; it is also most of what's left (about 200 MB, including Prisma Studio), and the worker carries it too because it shares the `db` package. `docker compose up` runs the API image several ways: `init-aws` creates the queues and bucket, `migrate` applies Prisma migrations, and only when both finish do `api` and `worker` start; `mock-receiver` joins with `--profile mock`. Migrations run as a separate one-off job, not on API startup, because several API instances starting at once would race to migrate the same database; Week 4 does the same thing as a one-off ECS task. One Floci-specific catch: its queue URLs say `localhost`, which inside a container is the container itself, so the SQS client is told to always use the configured endpoint (`useQueueUrlAsEndpoint: false`) while running locally.

### CI runs the integration tests against real PostgreSQL and Floci

Every push and pull request runs lint, type-check, formatting, unit tests, and the integration tests, with PostgreSQL 17 and Floci as GitHub Actions service containers, plus a Docker build of each image. Floci accepts any credentials, so CI needs no secrets at all: `AWS_ENDPOINT_URL` points at it and both keys are `test`. The integration tests create their own queues and migrate the test database themselves, so CI sets only five variables.

## Week 2: Delivery engine

### Signatures: HMAC-SHA256 over timestamp and raw body

Every webhook carries `Hookly-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>`, the same shape Stripe uses. The timestamp is inside the signed string, so it can't be swapped, and receivers reject anything more than 5 minutes old, which turns a captured request into something that can't be replayed later. The signature covers the raw body bytes, not re-serialised JSON, because two JSON encoders can produce different bytes for the same object. `verify` accepts several `v1=` values so a secret can be rotated without downtime, compares with `timingSafeEqual`, and checks every candidate without exiting early. The receiver deduplicates on the `Hookly-Event-Id` header, since at-least-once delivery means it will occasionally see the same event twice.

### The worker: long polling with a concurrency limit

The worker long-polls SQS (20-second waits, up to 10 messages) and runs at most `WORKER_CONCURRENCY` deliveries at once, asking for more as soon as a slot frees up instead of waiting for the whole batch. Long polling costs one request per 20 seconds when idle instead of a constant stream of empty polls. A slow receiver occupies one slot, not the whole worker. If the handler crashes, the message is simply left alone and SQS redelivers it after the visibility timeout; nothing is ever deleted until its outcome is recorded.

### Every attempt is recorded, in the same transaction as the status change

Each send writes a `delivery_attempts` row (status code, error, duration) and updates the delivery's status and attempt count in one transaction, so the history can never disagree with the status. Duplicate messages for a delivery that is already `succeeded` or `failed` are deleted without sending. Requests time out after 10 seconds, use `redirect: 'manual'` (following a redirect would skip the SSRF check on the new URL), and never read the response body, so a receiver can't make the worker download something huge. A `410 Gone` means the receiver wants no more webhooks, so the endpoint is disabled and later deliveries to it are marked `failed` without sending.

### Retries use the visibility timeout, not a scheduler

A failed attempt doesn't delete the message: the worker calls `ChangeMessageVisibility` with the next delay (0, 30s, 2m, 10m, 30m, 1h, 3h, 6h), and the message reappears in the queue when the next attempt is due. That needs no cron job, no "retry at" column to poll, and no extra queue; SQS keeps the state. Each delay gets ±20% random jitter, so a thousand deliveries that failed together during an outage don't all retry in the same second and knock the receiver over again (the thundering herd). The attempt number comes from SQS's `ApproximateReceiveCount`. That can overcount (a crash mid-delivery still counts as a receive), so a delivery may occasionally get fewer than 8 real attempts, but never more. SQS caps visibility at 12 hours, which is fine for this schedule but means a longer schedule would need delayed re-sends instead.

### Exhausted deliveries go to a dead-letter queue

The queue has a redrive policy with `maxReceiveCount` 8, taken from the same `MAX_DELIVERY_ATTEMPTS` constant the worker uses, so the two limits can't drift apart. After the 8th failure the worker marks the delivery `failed` and makes the message visible again at once; SQS sees it has been received too often and moves it to the DLQ. The DLQ keeps messages for 14 days, the SQS maximum, so there is time to fix the receiver and replay them. A message that crashes the worker every time (a poison message) also ends up there, instead of being retried forever.

### Graceful shutdown waits out the current long poll

On `SIGTERM` the worker stops asking for new messages, finishes every in-flight delivery, and exits, so a deploy never leaves a webhook half-sent or a result unrecorded. It deliberately does _not_ cancel the long poll that is already open: SQS may have handed messages to that request just before it was cancelled, and those would vanish for the visibility timeout and lose one of their 8 attempts, on every deploy. Instead it waits for the poll to return and delivers whatever it brought. The cost is a slower shutdown, up to about 30 seconds (20s poll plus a 10s request), so the worker's stop grace period is 40 seconds (Docker's default of 10 would kill it mid-delivery), and ECS needs the same in Week 4.

### A mock receiver and end-to-end tests

`apps/mock-receiver` is a small Express app that verifies every signature, fails a configurable share of requests (`FAIL_RATE`), answers slowly (`SLOW_RATE`, `MAX_DELAY_MS`), returns any status on `/status/<code>`, and reports totals on `GET /stats`. It only counts an event as a duplicate if it was already _accepted_, because a retry after a 500 is expected. The end-to-end tests run the real API, worker, and receiver against PostgreSQL and Floci: 100 events through a 30% failure rate all succeed, an always-failing endpoint ends up in the DLQ, a 410 disables the endpoint, stopping the worker mid-request loses nothing, and no request ever has an invalid signature. The 100-event test can fail by chance (about 1 run in 150, when some delivery fails all 8 times); I accepted that instead of seeding the randomness, because it keeps the test honest about real retries.

## Week 3: Dashboard and replay

### Replay reads PostgreSQL; the DLQ is only an alarm

`POST /deliveries/:id/replay` and `POST /endpoints/:id/replay-failed` (for when a receiver's outage ends) flip failed deliveries back to `pending` in one `UPDATE … WHERE status = 'failed' RETURNING id` and send a fresh SQS message for each. They never read the DLQ: the database already knows every failed delivery and why, while the DLQ is unordered, unqueryable, and expires after 14 days. Its depth is what an alarm should watch (Week 4), and its old messages are simply left to expire. The conditional update means two concurrent replays can't both enqueue the same delivery, and only failed deliveries replay, so a click can't re-send one that is still in flight. A replay to a disabled endpoint is refused (409), because the worker would just mark it failed again. A replayed delivery gets a full new round of 8 attempts, since the attempt number comes from the new message's receive count; the timeline therefore shows attempts 1–8, then 1 again, ordered by time, and `attemptCount` keeps the lifetime total.

### Logs are JSON; metrics ride on the log lines

Every service logs JSON lines through one shared pino logger, so CloudWatch Logs Insights can filter by field (`filter deliveryId = "…"`) instead of grepping text. The worker gives each attempt a child logger, so every delivery line carries `eventId`, `deliveryId` and `attempt`; tracing one webhook is a single query. Metrics use CloudWatch's Embedded Metric Format: the attempt's own log line carries an `_aws` block declaring `DeliverySucceeded`, `DeliveryFailed` and `DeliveryLatency` (namespace `Hookly`), and CloudWatch extracts them. That means no `PutMetricData` calls on the hot path, no extra SDK, nothing to batch or lose on shutdown, and the metric and the log that explains it can never disagree. The only dimension is `Service`: a per-endpoint dimension would be one billed metric per endpoint, and per-endpoint numbers already come from PostgreSQL (`/stats`). pino was chosen over Winston because its default output is already one JSON object per line, which is exactly what EMF needs.

### Terraform: shared modules, two thin environments

Eight modules (`network`, `queues`, `storage`, `registry`, `database`, `compute`, `monitoring`, `iam`) are called by `envs/local` (Floci: queues and bucket only) and `envs/aws` (everything). Only the provider block differs, so the queue settings tested locally are the ones deployed. The choices that matter for cost and safety are set in code, so nobody has to remember them in the console:

- **No NAT gateway.** Fargate tasks run in public subnets with public IPs. Security groups do the isolation: the API accepts only the load balancer, the worker accepts nothing, the mock receiver accepts only the worker, and the database accepts only the API and worker, from private subnets with no internet route.
- **The database is the smallest single-AZ RDS instance.** Its password is generated by Terraform, never written in a file, and handed to tasks as an SSM SecureString. It still sits in Terraform state, which is one more reason state is never committed.
- **One IAM role per job.** The API may only `SendMessage` to the queue and `PutObject` to the bucket. The worker may only receive, delete and delay messages. The mock receiver and the migration task get no task role at all. The execution role may read only `/hookly/*` parameters. Granting by path rather than by parameter ARN avoids a circular dependency between the `iam` module and the modules that create the parameters.
- **The worker reaches the mock receiver by a private DNS name** (Cloud Map, `mock-receiver.hookly.local`), allow-listed past the SSRF check. That is also why the demo tasks run with `NODE_ENV=demo`: the production URL policy (https only, no private hosts) would rightly refuse this target.
- **Terraform ignores changes to the services' task definitions.** CD (Day 24) registers new revisions, and Terraform would otherwise roll them back.
- **The queue-age alarm fires at 15 minutes.** That threshold works because SQS leaves messages received 3 or more times out of `ApproximateAgeOfOldestMessage`, so deliveries in long retry backoff don't trip it.

The Floci queue and bucket already existed (created by `init-aws`), so they were imported into state instead of being recreated. `init-aws` stays as a dependency-free mirror for compose and CI; the cost is two definitions to keep in sync.
