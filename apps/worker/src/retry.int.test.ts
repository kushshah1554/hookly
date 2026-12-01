import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  CreateQueueCommand,
  DeleteQueueCommand,
  GetQueueAttributesCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrisma } from '@hookly/db';
import { MAX_DELIVERY_ATTEMPTS } from '@hookly/shared';
import { createDelivery, truncateAll } from '../../../test/fixtures.js';
import { testDatabaseUrl } from '../../../test/load-env.js';
import { createDeliver } from './deliver.js';
import { createHandler } from './handler.js';
import { runPoller } from './poller.js';

const db = createPrisma(testDatabaseUrl());
const sqs = new SQSClient({ useQueueUrlAsEndpoint: false });
const run = randomUUID().slice(0, 8);
let queueUrl: string;
let dlqUrl: string;
let requests = 0;
let server: Server;
let base: string;

beforeAll(async () => {
  dlqUrl = (await sqs.send(new CreateQueueCommand({ QueueName: `hookly-retry-dlq-${run}` })))
    .QueueUrl!;
  const { Attributes } = await sqs.send(
    new GetQueueAttributesCommand({ QueueUrl: dlqUrl, AttributeNames: ['QueueArn'] }),
  );
  queueUrl = (
    await sqs.send(
      new CreateQueueCommand({
        QueueName: `hookly-retry-${run}`,
        Attributes: {
          RedrivePolicy: JSON.stringify({
            deadLetterTargetArn: Attributes!.QueueArn,
            maxReceiveCount: String(MAX_DELIVERY_ATTEMPTS),
          }),
        },
      }),
    )
  ).QueueUrl!;
  server = createServer((_req, res) => {
    requests++;
    res.writeHead(500).end();
  }).listen(0);
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
  await truncateAll(db);
});

afterAll(async () => {
  server.closeAllConnections();
  server.close();
  await sqs.send(new DeleteQueueCommand({ QueueUrl: queueUrl }));
  await sqs.send(new DeleteQueueCommand({ QueueUrl: dlqUrl }));
  await db.$disconnect();
});

describe('retry chain', () => {
  it(
    `makes ${MAX_DELIVERY_ATTEMPTS} attempts, marks the delivery failed, and dead-letters the message`,
    { timeout: 45_000 },
    async () => {
      const delivery = await createDelivery(db, { url: `${base}/hook` });
      await sqs.send(
        new SendMessageCommand({
          QueueUrl: queueUrl,
          MessageBody: JSON.stringify({ deliveryId: delivery.id }),
        }),
      );

      const controller = new AbortController();
      const handle = createHandler({
        db,
        deliver: createDeliver({
          db,
          urlPolicy: { allowHttp: true, allowPrivateHosts: ['localhost'] },
          retryDelayScale: 0, // every backoff becomes 0s so the chain runs immediately
        }),
      });
      const worker = runPoller({ sqs, queueUrl, handle, signal: controller.signal });

      // Wait for the message to reach the DLQ.
      let deadLetters: string[] = [];
      for (let i = 0; i < 100 && deadLetters.length === 0; i++) {
        const { Messages = [] } = await sqs.send(
          new ReceiveMessageCommand({ QueueUrl: dlqUrl, WaitTimeSeconds: 0 }),
        );
        deadLetters = Messages.map((m) => m.Body ?? '');
        if (deadLetters.length === 0) await new Promise((r) => setTimeout(r, 200));
      }
      controller.abort();
      await worker;

      expect(deadLetters).toEqual([JSON.stringify({ deliveryId: delivery.id })]);
      expect(requests).toBe(MAX_DELIVERY_ATTEMPTS);
      const after = await db.delivery.findUniqueOrThrow({
        where: { id: delivery.id },
        include: { attempts: { orderBy: { attemptNo: 'asc' } } },
      });
      expect(after.status).toBe('failed');
      expect(after.attemptCount).toBe(MAX_DELIVERY_ATTEMPTS);
      expect(after.attempts.map((a) => a.attemptNo)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(after.attempts.every((a) => a.statusCode === 500)).toBe(true);
    },
  );
});
