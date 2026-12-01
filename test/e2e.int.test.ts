/**
 * End to end: real API → PostgreSQL → SQS (Floci) → worker → mock receiver, all in this process.
 * One worker runs for the whole file (stopping one waits out its 20s long poll); the last test stops it.
 */
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import {
  CreateQueueCommand,
  DeleteQueueCommand,
  GetQueueAttributesCommand,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { generateApiKey, MAX_DELIVERY_ATTEMPTS, type UrlPolicy } from '@hookly/shared';
import { createPrisma } from '../packages/db/src/index.js';
import { createApp } from '../apps/api/src/app.js';
import { createReceiver, type ReceiverConfig } from '../apps/mock-receiver/src/receiver.js';
import { createDeliver } from '../apps/worker/src/deliver.js';
import { createHandler } from '../apps/worker/src/handler.js';
import { runPoller } from '../apps/worker/src/poller.js';
import { truncateAll } from './fixtures.js';
import { testDatabaseUrl } from './load-env.js';

const db = createPrisma(testDatabaseUrl());
const sqs = new SQSClient({ useQueueUrlAsEndpoint: false });
const s3 = new S3Client({ forcePathStyle: true });
const run = randomUUID().slice(0, 8);
const payloadBucket = 'hookly-test-payloads';
const urlPolicy: UrlPolicy = { allowHttp: true, allowPrivateHosts: ['localhost'] };
const servers: Server[] = [];
let queueUrl: string;
let dlqUrl: string;
let api: string;
let apiKey: string;

const listen = (server: Server) => {
  servers.push(server);
  return `http://localhost:${(server.address() as AddressInfo).port}`;
};

beforeAll(async () => {
  dlqUrl = (await sqs.send(new CreateQueueCommand({ QueueName: `hookly-e2e-dlq-${run}` })))
    .QueueUrl!;
  const { Attributes } = await sqs.send(
    new GetQueueAttributesCommand({ QueueUrl: dlqUrl, AttributeNames: ['QueueArn'] }),
  );
  queueUrl = (
    await sqs.send(
      new CreateQueueCommand({
        QueueName: `hookly-e2e-${run}`,
        Attributes: {
          RedrivePolicy: JSON.stringify({
            deadLetterTargetArn: Attributes!.QueueArn,
            maxReceiveCount: String(MAX_DELIVERY_ATTEMPTS),
          }),
        },
      }),
    )
  ).QueueUrl!;
  await s3.send(new CreateBucketCommand({ Bucket: payloadBucket })).catch((err: Error) => {
    if (err.name !== 'BucketAlreadyOwnedByYou' && err.name !== 'BucketAlreadyExists') throw err;
  });
  api = listen(createApp({ db, sqs, s3, queueUrl, payloadBucket, urlPolicy }).listen(0));
  const handle = createHandler({
    db,
    deliver: createDeliver({ db, urlPolicy, retryDelayScale: 0 }), // retries run immediately
  });
  workerDone = runPoller({ sqs, queueUrl, handle, signal: worker.signal });
});

beforeEach(async () => {
  await truncateAll(db);
  const key = generateApiKey();
  await db.app.create({ data: { name: 'E2E', apiKeyHash: key.hash, apiKeyPrefix: key.prefix } });
  apiKey = key.key;
});

afterAll(async () => {
  await stopWorker();
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  await sqs.send(new DeleteQueueCommand({ QueueUrl: queueUrl }));
  await sqs.send(new DeleteQueueCommand({ QueueUrl: dlqUrl }));
  await db.$disconnect();
});

const worker = new AbortController();
let workerDone: Promise<void>;
/** What the worker does on SIGTERM: stop receiving, finish in-flight deliveries. Safe to call twice. */
const stopWorker = async () => {
  worker.abort();
  await workerDone;
};

/** A mock receiver plus an endpoint pointing at `path` on it, with the endpoint's secret wired in. */
async function receiverWithEndpoint(path: string, config: Partial<ReceiverConfig> = {}) {
  const secrets: string[] = [];
  const receiver = createReceiver({ secrets, failRate: 0, slowRate: 0, maxDelayMs: 0, ...config });
  const base = listen(receiver.app.listen(0));
  const res = await call('POST', '/endpoints', {
    url: `${base}${path}`,
    eventTypes: ['order.created'],
  });
  const endpoint = (await res.json()) as { id: string; secret: string };
  secrets.push(endpoint.secret);
  return { stats: receiver.stats, endpointId: endpoint.id };
}

const call = (method: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${api}${path}`, {
    method,
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

async function publish(n: number) {
  const res = await call(
    'POST',
    '/events',
    { type: 'order.created', payload: { n } },
    { 'idempotency-key': `e2e-${n}` },
  );
  expect(res.status).toBe(202);
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 200));
  }
}

const countDeliveries = (status: 'succeeded' | 'failed') =>
  db.delivery.count({ where: { status } });

describe('end to end', () => {
  it(
    'delivers 100 events through a receiver failing 30% of requests',
    { timeout: 90_000 },
    async () => {
      const { stats } = await receiverWithEndpoint('/hooks', {
        failRate: 0.3,
        slowRate: 0.2,
        maxDelayMs: 200,
      });
      for (let n = 1; n <= 100; n++) await publish(n);

      await waitFor(async () => (await countDeliveries('succeeded')) === 100);
      expect(stats.injectedFailures).toBeGreaterThan(0); // retries really happened
      expect(stats.invalidSignature).toBe(0);
      expect(stats.duplicate).toBe(0);
      expect(stats.accepted).toBe(100);
      expect(await db.deliveryAttempt.count()).toBe(stats.received);
    },
  );

  it(
    'dead-letters an endpoint that always fails and marks the delivery failed',
    { timeout: 60_000 },
    async () => {
      const { stats } = await receiverWithEndpoint('/status/500');
      await publish(1);

      await waitFor(async () => (await countDeliveries('failed')) === 1);
      let deadLetters = 0;
      await waitFor(async () => {
        const { Messages = [] } = await sqs.send(new ReceiveMessageCommand({ QueueUrl: dlqUrl }));
        deadLetters += Messages.length;
        return deadLetters > 0;
      });
      expect(deadLetters).toBe(1);
      expect(stats.received).toBe(MAX_DELIVERY_ATTEMPTS);
      expect(stats.invalidSignature).toBe(0);
    },
  );

  it('disables an endpoint that answers 410 Gone', async () => {
    const { stats, endpointId } = await receiverWithEndpoint('/status/410');
    await publish(1);

    await waitFor(async () => (await countDeliveries('failed')) === 1);
    const endpoint = await db.endpoint.findUniqueOrThrow({ where: { id: endpointId } });
    expect(endpoint.status).toBe('disabled');
    expect(stats.received).toBe(1); // no retries after 410
    expect(stats.invalidSignature).toBe(0);
  });

  it(
    'finishes an in-flight delivery when stopped mid-request, losing nothing',
    { timeout: 45_000 },
    async () => {
      // Every response takes ~1s, so the worker is stopped while the request is open.
      const { stats } = await receiverWithEndpoint('/hooks', {
        slowRate: 1,
        maxDelayMs: 1000,
        random: () => 0.999,
      });
      await publish(1);
      await waitFor(async () => stats.received === 1, 20_000);

      await stopWorker(); // waits for the open request and the current long poll (up to 20s)
      expect(stats.accepted).toBe(1);
      expect(await countDeliveries('succeeded')).toBe(1);
      // The message was deleted before the worker exited: nothing left to redeliver.
      const { Messages = [] } = await sqs.send(
        new ReceiveMessageCommand({ QueueUrl: queueUrl, VisibilityTimeout: 0 }),
      );
      expect(Messages).toEqual([]);
    },
  );
});
