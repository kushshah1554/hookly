import { S3Client } from '@aws-sdk/client-s3';
import { SQSClient } from '@aws-sdk/client-sqs';
import { createPrisma } from '@hookly/db';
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
  sqs: new SQSClient({}),
  s3: new S3Client({ forcePathStyle: local }),
  queueUrl: required('SQS_DELIVERY_QUEUE_URL'),
  payloadBucket: required('S3_PAYLOAD_BUCKET'),
  allowHttp: process.env.NODE_ENV !== 'production',
};

createApp(deps).listen(port, () => console.log(`API listening on :${port}`));
startSweeper(deps);
