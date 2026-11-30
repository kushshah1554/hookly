import { S3Client } from '@aws-sdk/client-s3';
import { SQSClient } from '@aws-sdk/client-sqs';
import { createPrisma } from '@hookly/db';
import { urlPolicyFromEnv } from '@hookly/shared';
import { createApp } from './app.js';
import { startSweeper } from './sweeper.js';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const port = Number(process.env.PORT ?? 3000);
// SDK clients read AWS_ENDPOINT_URL themselves; Floci needs path-style S3 URLs.
const local = Boolean(process.env.AWS_ENDPOINT_URL);

const deps = {
  db: createPrisma(),
  // Floci's queue URLs say localhost, which is wrong inside a container: always use the configured endpoint.
  sqs: new SQSClient({ useQueueUrlAsEndpoint: !local }),
  s3: new S3Client({ forcePathStyle: local }),
  queueUrl: required('SQS_DELIVERY_QUEUE_URL'),
  payloadBucket: required('S3_PAYLOAD_BUCKET'),
  urlPolicy: urlPolicyFromEnv(),
};

const server = createApp(deps).listen(port, () => console.log(`API listening on :${port}`));
const stopSweeper = startSweeper(deps);

// Docker/ECS send SIGTERM on stop: finish in-flight requests, then close the DB pool.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    console.log(`${signal} received, shutting down`);
    stopSweeper();
    server.close(() => void deps.db.$disconnect().finally(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
