import { SQSClient } from '@aws-sdk/client-sqs';
import { createPrisma } from '@hookly/db';
import { urlPolicyFromEnv } from '@hookly/shared';
import { createHandler } from './handler.js';
import { runPoller } from './poller.js';
import { createDeliver } from './deliver.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

// Floci's queue URLs say localhost, which is wrong inside a container: use the configured endpoint.
const sqs = new SQSClient({ useQueueUrlAsEndpoint: !process.env.AWS_ENDPOINT_URL });
const db = createPrisma();
const controller = new AbortController();

const handle = createHandler({
  db,
  deliver: createDeliver({
    db,
    urlPolicy: urlPolicyFromEnv(),
    retryDelayScale: Number(process.env.RETRY_DELAY_SCALE ?? 1),
  }),
});

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    console.log(`${signal} received, finishing in-flight messages`);
    controller.abort();
  });
}

const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 10);
console.log(`worker polling with concurrency ${concurrency}`);
await runPoller({
  sqs,
  queueUrl: required('SQS_DELIVERY_QUEUE_URL'),
  handle,
  concurrency,
  signal: controller.signal,
});
await db.$disconnect();
console.log('worker stopped');
