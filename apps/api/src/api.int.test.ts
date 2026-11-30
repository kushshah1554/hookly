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
