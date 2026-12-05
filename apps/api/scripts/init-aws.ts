/**
 * Creates the delivery queue, its DLQ, and the payload bucket. Safe to re-run.
 * Names come from SQS_DELIVERY_QUEUE_URL and S3_PAYLOAD_BUCKET, so they always match the API's config.
 * Terraform (infra/terraform/envs/local) is the source of truth for these resources; this script mirrors it
 * so `docker compose up` and CI need no Terraform. shortcut: two definitions can drift; keep them in sync.
 */
import { CreateBucketCommand, HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import {
  CreateQueueCommand,
  GetQueueAttributesCommand,
  ListQueuesCommand,
  SetQueueAttributesCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { MAX_DELIVERY_ATTEMPTS } from '@hookly/shared';

const MAX_RECEIVE_COUNT = MAX_DELIVERY_ATTEMPTS; // SQS dead-letters after the worker's last attempt
const FOURTEEN_DAYS = String(14 * 24 * 60 * 60); // SQS maximum: keep dead letters long enough to replay

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const queueName = new URL(required('SQS_DELIVERY_QUEUE_URL')).pathname.split('/').at(-1) ?? '';
if (!queueName) throw new Error('SQS_DELIVERY_QUEUE_URL has no queue name');
const bucket = required('S3_PAYLOAD_BUCKET');
// Floci's queue URLs say localhost, which is wrong inside a container: use the configured endpoint.
const sqs = new SQSClient({ useQueueUrlAsEndpoint: false });
const s3 = new S3Client({ forcePathStyle: true });

// Floci may still be starting (e.g. under docker compose): wait up to 30s.
for (let i = 0; ; i++) {
  try {
    await sqs.send(new ListQueuesCommand({}));
    break;
  } catch (err) {
    if (i >= 30) throw err;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

// Attributes are set after creating: CreateQueue fails if the queue exists with different ones.
const { QueueUrl: dlqUrl } = await sqs.send(
  new CreateQueueCommand({ QueueName: `${queueName}-dlq` }),
);
await sqs.send(
  new SetQueueAttributesCommand({
    QueueUrl: dlqUrl,
    Attributes: { MessageRetentionPeriod: FOURTEEN_DAYS },
  }),
);
const { Attributes } = await sqs.send(
  new GetQueueAttributesCommand({ QueueUrl: dlqUrl, AttributeNames: ['QueueArn'] }),
);
const { QueueUrl } = await sqs.send(new CreateQueueCommand({ QueueName: queueName }));
await sqs.send(
  new SetQueueAttributesCommand({
    QueueUrl,
    Attributes: {
      RedrivePolicy: JSON.stringify({
        deadLetterTargetArn: Attributes?.QueueArn,
        maxReceiveCount: String(MAX_RECEIVE_COUNT),
      }),
    },
  }),
);

try {
  await s3.send(new HeadBucketCommand({ Bucket: bucket }));
} catch {
  await s3.send(new CreateBucketCommand({ Bucket: bucket }));
}

console.log(
  `Ready: queue ${queueName} (+ ${queueName}-dlq, maxReceiveCount ${MAX_RECEIVE_COUNT}), bucket ${bucket}`,
);
