import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import {
  CreateQueueCommand,
  DeleteMessageBatchCommand,
  DeleteQueueCommand,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPrisma } from '@hookly/db';
import { generateApiKey, type DeliveryMessage } from '@hookly/shared';
import { testDatabaseUrl } from '../../../test/load-env.js';
import { createApp } from './app.js';
import { sweepOnce } from './sweeper.js';

const db = createPrisma(testDatabaseUrl());
const sqs = new SQSClient({});
const s3 = new S3Client({ forcePathStyle: true });
const run = randomUUID().slice(0, 8);
const payloadBucket = 'hookly-test-payloads'; // reused across runs; archives are disposable
let queueUrl: string;
let server: Server;
let base: string;

beforeAll(async () => {
  queueUrl = (await sqs.send(new CreateQueueCommand({ QueueName: `hookly-test-${run}` })))
    .QueueUrl!;
  await s3.send(new CreateBucketCommand({ Bucket: payloadBucket })).catch((err: Error) => {
    if (err.name !== 'BucketAlreadyOwnedByYou' && err.name !== 'BucketAlreadyExists') throw err;
  });
  server = createApp({
    db,
    sqs,
    s3,
    queueUrl,
    payloadBucket,
    urlPolicy: { allowHttp: true },
  }).listen(0);
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.close();
  await sqs.send(new DeleteQueueCommand({ QueueUrl: queueUrl }));
  await db.$disconnect();
});

beforeEach(async () => {
  await db.$executeRawUnsafe(
    'TRUNCATE apps, endpoints, events, deliveries, delivery_attempts CASCADE',
  );
  await drainQueue();
});

/** Receives and deletes every message, returning their delivery ids. */
async function drainQueue(): Promise<string[]> {
  const ids: string[] = [];
  for (;;) {
    const { Messages = [] } = await sqs.send(
      new ReceiveMessageCommand({
        QueueUrl: queueUrl,
        MaxNumberOfMessages: 10,
        WaitTimeSeconds: 0,
      }),
    );
    if (Messages.length === 0) return ids;
    ids.push(...Messages.map((m) => (JSON.parse(m.Body!) as DeliveryMessage).deliveryId));
    await sqs.send(
      new DeleteMessageBatchCommand({
        QueueUrl: queueUrl,
        Entries: Messages.map((m, i) => ({ Id: String(i), ReceiptHandle: m.ReceiptHandle! })),
      }),
    );
  }
}

async function createTestApp(name = 'Test App') {
  const { key, prefix, hash } = generateApiKey();
  const app = await db.app.create({ data: { name, apiKeyHash: hash, apiKeyPrefix: prefix } });
  return { app, key };
}

function call(key: string, method: string, path: string, body?: unknown, headers = {}) {
  return fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...headers },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

const publish = (key: string, idempotencyKey: string, payload: object = { orderId: 1 }) =>
  call(
    key,
    'POST',
    '/events',
    { type: 'order.created', payload },
    { 'idempotency-key': idempotencyKey },
  );

describe('accounts', () => {
  const post = (path: string, body: unknown, token = '') => call(token, 'POST', path, body);

  it('signs up, signs in, and rotates the API key', async () => {
    const signup = await post('/auth/signup', {
      name: 'Acme',
      email: 'Owner@Acme.test',
      password: 'longenough',
    });
    expect(signup.status).toBe(201);
    const { token, apiKey } = (await signup.json()) as { token: string; apiKey: string };
    expect((await call(apiKey, 'GET', '/me')).status).toBe(200);

    expect(
      (await post('/auth/signup', { name: 'x', email: 'owner@acme.test', password: 'longenough' }))
        .status,
    ).toBe(409);
    expect(
      (await post('/auth/login', { email: 'owner@acme.test', password: 'wrongpass' })).status,
    ).toBe(401);
    const login = await post('/auth/login', { email: 'owner@acme.test', password: 'longenough' });
    expect(login.status).toBe(200);

    // An API key cannot rotate itself; a session can, and the old key stops working.
    expect((await post('/me/api-key/rotate', {}, apiKey)).status).toBe(403);
    const rotate = await post('/me/api-key/rotate', {}, token);
    expect(rotate.status).toBe(200);
    const { apiKey: newKey } = (await rotate.json()) as { apiKey: string };
    expect((await call(apiKey, 'GET', '/me')).status).toBe(401);
    expect((await call(newKey, 'GET', '/me')).status).toBe(200);

    expect((await post('/me/logout', {}, token)).status).toBe(204);
    expect((await call(token, 'GET', '/me')).status).toBe(401);
  });
});

describe('POST /events', () => {
  it('returns the same event id when the idempotency key is reused', async () => {
    const { key } = await createTestApp();
    await call(key, 'POST', '/endpoints', {
      url: 'https://1.1.1.1/a',
      eventTypes: ['order.created'],
    });

    const first = await publish(key, 'order-1');
    const second = await publish(key, 'order-1');

    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    const { id } = (await first.json()) as { id: string };
    expect(await second.json()).toEqual({ id });
    expect(await db.event.count()).toBe(1);
    expect(await db.delivery.count()).toBe(1);
  });

  it('creates one delivery and one queue message per subscribed endpoint', async () => {
    const { key } = await createTestApp();
    for (const path of ['a', 'b', 'c']) {
      const res = await call(key, 'POST', '/endpoints', {
        url: `https://1.1.1.1/${path}`,
        eventTypes: ['order.created'],
      });
      expect(res.status).toBe(201);
    }
    // Not subscribed to this type: must get nothing.
    await call(key, 'POST', '/endpoints', {
      url: 'https://1.1.1.1/x',
      eventTypes: ['user.created'],
    });

    const res = await publish(key, 'order-2');
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as { id: string };

    const deliveries = await db.delivery.findMany({ where: { eventId: id } });
    expect(deliveries).toHaveLength(3);
    expect(deliveries.every((d) => d.status === 'queued')).toBe(true);
    expect((await drainQueue()).sort()).toEqual(deliveries.map((d) => d.id).sort());
  });

  it('requires an Idempotency-Key header', async () => {
    const { key } = await createTestApp();
    const res = await call(key, 'POST', '/events', { type: 'order.created', payload: {} });
    expect(res.status).toBe(400);
  });
});

describe('authentication', () => {
  it('returns 401 for a wrong API key', async () => {
    await createTestApp();
    const res = await call(generateApiKey().key, 'GET', '/endpoints');
    expect(res.status).toBe(401);
  });

  it("does not let one app read another app's endpoint", async () => {
    const a = await createTestApp('A');
    const b = await createTestApp('B');
    const created = await call(a.key, 'POST', '/endpoints', {
      url: 'https://1.1.1.1/a',
      eventTypes: ['order.created'],
    });
    const { id } = (await created.json()) as { id: string };
    expect((await call(b.key, 'GET', `/endpoints/${id}`)).status).toBe(404);
    expect((await call(b.key, 'DELETE', `/endpoints/${id}`)).status).toBe(404);
  });
});

describe('POST /endpoints', () => {
  it.each([
    'http://10.0.0.1/hook',
    'http://169.254.169.254/latest/meta-data/',
    'http://127.0.0.1:5432',
  ])('rejects private-network URL %s', async (url) => {
    const { key } = await createTestApp();
    const res = await call(key, 'POST', '/endpoints', { url, eventTypes: ['order.created'] });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'invalid_url' });
    expect(await db.endpoint.count()).toBe(0);
  });
});

describe('POST /endpoints/:id/rotate-secret', () => {
  it('replaces the secret, and only for the owning app', async () => {
    const { key } = await createTestApp();
    const created = (await (
      await call(key, 'POST', '/endpoints', { url: 'https://1.1.1.1/a', eventTypes: ['a.b'] })
    ).json()) as { id: string; secret: string };

    const res = await call(key, 'POST', `/endpoints/${created.id}/rotate-secret`);
    expect(res.status).toBe(200);
    const { secret } = (await res.json()) as { secret: string };
    expect(secret).toMatch(/^whsec_/);
    expect(secret).not.toBe(created.secret);
    expect((await db.endpoint.findUniqueOrThrow({ where: { id: created.id } })).secret).toBe(
      secret,
    );

    const other = await createTestApp('Other');
    expect((await call(other.key, 'POST', `/endpoints/${created.id}/rotate-secret`)).status).toBe(
      404,
    );
  });
});

describe('sweeper', () => {
  it('re-enqueues only deliveries stuck in pending for over 60 seconds', async () => {
    const { app } = await createTestApp();
    const endpoint = await db.endpoint.create({
      data: {
        appId: app.id,
        url: 'https://1.1.1.1/a',
        secret: 'whsec_x',
        eventTypes: ['order.created'],
      },
    });
    const event = await db.event.create({
      data: { appId: app.id, type: 'order.created', payload: {}, idempotencyKey: 'k' },
    });
    const endpoint2 = await db.endpoint.create({
      data: {
        appId: app.id,
        url: 'https://1.1.1.1/b',
        secret: 'whsec_y',
        eventTypes: ['order.created'],
      },
    });
    const stuck = await db.delivery.create({
      data: {
        eventId: event.id,
        endpointId: endpoint.id,
        createdAt: new Date(Date.now() - 120_000),
      },
    });
    const fresh = await db.delivery.create({
      data: { eventId: event.id, endpointId: endpoint2.id },
    });

    expect(await sweepOnce({ db, sqs, queueUrl })).toBe(1);

    expect((await db.delivery.findUniqueOrThrow({ where: { id: stuck.id } })).status).toBe(
      'queued',
    );
    expect((await db.delivery.findUniqueOrThrow({ where: { id: fresh.id } })).status).toBe(
      'pending',
    );
    expect(await drainQueue()).toEqual([stuck.id]);
  });
});

describe('dashboard reads', () => {
  type Page = {
    data: { id: string; type: string; deliveries: { status: string }[] }[];
    nextCursor: string | null;
  };
  const list = async (key: string, query = '') =>
    (await (await call(key, 'GET', `/events${query}`)).json()) as Page;

  async function appWithEndpoints(count: number) {
    const { app, key } = await createTestApp();
    for (let i = 0; i < count; i++) {
      await call(key, 'POST', '/endpoints', {
        url: `https://1.1.1.1/${i}`,
        eventTypes: ['order.created'],
      });
    }
    return { app, key };
  }

  it('pages through events newest first with a cursor, scoped to the app', async () => {
    const { key } = await appWithEndpoints(1);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      ids.push(((await (await publish(key, `p-${i}`)).json()) as { id: string }).id);
    }
    const other = await createTestApp('Other');
    await publish(other.key, 'other-1');

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Page = await list(key, `?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...page.data.map((e) => e.id));
      cursor = page.nextCursor;
      pages++;
    } while (cursor);

    expect(pages).toBe(3);
    expect(seen).toEqual(ids.toReversed());
  });

  it('filters by event type and by delivery status', async () => {
    const { key } = await appWithEndpoints(1);
    await publish(key, 'a');
    const { id: failedId } = (await (await publish(key, 'b')).json()) as { id: string };
    await call(
      key,
      'POST',
      '/events',
      { type: 'user.created', payload: {} },
      { 'idempotency-key': 'c' },
    );
    await db.delivery.updateMany({ where: { eventId: failedId }, data: { status: 'failed' } });

    const failed = await list(key, '?status=failed');
    expect(failed.data.map((e) => e.id)).toEqual([failedId]);
    expect(failed.data[0]!.deliveries[0]!.status).toBe('failed');
    expect((await list(key, '?type=user.created')).data.map((e) => e.type)).toEqual([
      'user.created',
    ]);
  });

  it('rejects a bad cursor or query', async () => {
    const { key } = await createTestApp();
    expect((await call(key, 'GET', '/events?cursor=garbage')).status).toBe(400);
    expect((await call(key, 'GET', '/events?limit=1000')).status).toBe(400);
    expect((await call(key, 'GET', '/events?status=lost')).status).toBe(400);
  });

  it('returns one event with its deliveries and every attempt, only to its app', async () => {
    const { key } = await appWithEndpoints(1);
    const { id } = (await (await publish(key, 'd-1')).json()) as { id: string };
    const delivery = await db.delivery.findFirstOrThrow({ where: { eventId: id } });
    for (const [attemptNo, statusCode] of [
      [1, 500],
      [2, 200],
    ] as const) {
      await db.deliveryAttempt.create({
        data: { deliveryId: delivery.id, attemptNo, statusCode, durationMs: 10 },
      });
    }

    const res = await call(key, 'GET', `/events/${id}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      payload: unknown;
      appId?: string;
      deliveries: {
        endpoint: { url: string };
        attempts: { attemptNo: number; statusCode: number }[];
      }[];
    };
    expect(body.payload).toEqual({ orderId: 1 });
    expect(body.appId).toBeUndefined();
    expect(body.deliveries[0]!.endpoint.url).toBe('https://1.1.1.1/0');
    expect(body.deliveries[0]!.attempts.map((a) => [a.attemptNo, a.statusCode])).toEqual([
      [1, 500],
      [2, 200],
    ]);

    const other = await createTestApp('Other');
    expect((await call(other.key, 'GET', `/events/${id}`)).status).toBe(404);
    expect((await call(key, 'GET', '/events/not-a-uuid')).status).toBe(404);
  });

  it('computes success rate, failures, average attempts and p95 latency over 24 hours', async () => {
    const { key } = await appWithEndpoints(3);
    const empty = await (await call(key, 'GET', '/stats')).json();
    expect(empty).toMatchObject({ deliveries: 0, successRate: null, p95LatencyMs: null });

    const { id } = (await (await publish(key, 's-1')).json()) as { id: string };
    const [a, b, c] = await db.delivery.findMany({ where: { eventId: id } });
    const at = (ms: number) => new Date(a!.createdAt.getTime() + ms);
    await db.delivery.update({
      where: { id: a!.id },
      data: { status: 'succeeded', attemptCount: 1, deliveredAt: at(1000) },
    });
    await db.delivery.update({
      where: { id: b!.id },
      data: {
        status: 'succeeded',
        attemptCount: 3,
        createdAt: a!.createdAt,
        deliveredAt: at(2000),
      },
    });
    await db.delivery.update({ where: { id: c!.id }, data: { status: 'failed', attemptCount: 8 } });
    // Older than the window: ignored.
    const old = await publish(key, 's-old');
    const { id: oldId } = (await old.json()) as { id: string };
    await db.delivery.updateMany({
      where: { eventId: oldId },
      data: { status: 'failed', createdAt: new Date(Date.now() - 25 * 3600_000) },
    });

    const stats = (await (await call(key, 'GET', '/stats')).json()) as {
      hourly: { total: number; succeeded: number; failed: number }[];
    };
    expect(stats.hourly).toHaveLength(24);
    expect(stats.hourly.at(-1)).toMatchObject({ total: 3, succeeded: 2, failed: 1 });
    expect(stats.hourly.reduce((sum, h) => sum + h.total, 0)).toBe(3);
    expect(stats).toMatchObject({
      windowHours: 24,
      deliveries: 3,
      succeeded: 2,
      failed: 1,
      successRate: 2 / 3,
      avgAttempts: 4,
      p95LatencyMs: 1950, // interpolated between 1000 and 2000
    });
  });

  it('sends a test event to one endpoint only', async () => {
    const { key } = await appWithEndpoints(2);
    const [target, other] = (
      (await (await call(key, 'GET', '/endpoints')).json()) as { data: { id: string }[] }
    ).data;
    const res = await call(key, 'POST', `/endpoints/${target!.id}/test`);
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as { id: string };

    const deliveries = await db.delivery.findMany({ where: { eventId: id } });
    expect(deliveries.map((d) => [d.endpointId, d.status])).toEqual([[target!.id, 'queued']]);
    expect(await drainQueue()).toEqual([deliveries[0]!.id]);
    expect((await db.event.findUniqueOrThrow({ where: { id } })).type).toBe('hookly.test');

    await call(key, 'PATCH', `/endpoints/${other!.id}`, { status: 'disabled' });
    expect((await call(key, 'POST', `/endpoints/${other!.id}/test`)).status).toBe(409);
  });

  it('answers health checks without an API key', async () => {
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
    const ready = await fetch(`${base}/readyz`);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ status: 'ready' });
  });
});

describe('replay', () => {
  /** An app with one endpoint and `count` deliveries to it, all marked failed after 8 attempts. */
  async function failedDeliveries(count: number) {
    const { key } = await createTestApp();
    const endpoint = (await (
      await call(key, 'POST', '/endpoints', {
        url: 'https://1.1.1.1/a',
        eventTypes: ['order.created'],
      })
    ).json()) as { id: string };
    for (let i = 0; i < count; i++) await publish(key, `r-${i}`);
    await db.delivery.updateMany({ data: { status: 'failed', attemptCount: 8 } });
    await drainQueue();
    const ids = (await db.delivery.findMany({ select: { id: true } })).map((d) => d.id);
    return { key, endpointId: endpoint.id, ids };
  }

  it('re-enqueues one failed delivery, keeping its attempt count; only failed ones replay', async () => {
    const { key, ids } = await failedDeliveries(1);
    const res = await call(key, 'POST', `/deliveries/${ids[0]}/replay`);
    expect(res.status).toBe(202);

    const after = await db.delivery.findUniqueOrThrow({ where: { id: ids[0]! } });
    expect(after).toMatchObject({ status: 'queued', attemptCount: 8 });
    expect(await drainQueue()).toEqual(ids);
    expect((await call(key, 'POST', `/deliveries/${ids[0]}/replay`)).status).toBe(409); // now queued
  });

  it('is scoped to the app and refuses a disabled endpoint', async () => {
    const { key, endpointId, ids } = await failedDeliveries(1);
    const other = await createTestApp('Other');
    expect((await call(other.key, 'POST', `/deliveries/${ids[0]}/replay`)).status).toBe(404);
    expect((await call(key, 'POST', '/deliveries/not-a-uuid/replay')).status).toBe(404);

    await call(key, 'PATCH', `/endpoints/${endpointId}`, { status: 'disabled' });
    expect((await call(key, 'POST', `/deliveries/${ids[0]}/replay`)).status).toBe(409);
    expect((await call(key, 'POST', `/endpoints/${endpointId}/replay-failed`)).status).toBe(409);
    expect(await drainQueue()).toEqual([]);
  });

  it('bulk-replays every failed delivery of one endpoint and nothing else', async () => {
    const { key, endpointId, ids } = await failedDeliveries(3);
    await db.delivery.update({ where: { id: ids[0]! }, data: { status: 'succeeded' } });

    const res = await call(key, 'POST', `/endpoints/${endpointId}/replay-failed`);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ replayed: 2 });
    expect((await drainQueue()).toSorted()).toEqual(ids.slice(1).toSorted());
    expect(await db.delivery.count({ where: { status: 'succeeded' } })).toBe(1);
  });
});
