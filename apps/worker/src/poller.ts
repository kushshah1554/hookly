import {
  DeleteMessageCommand,
  ReceiveMessageCommand,
  type Message,
  type SQSClient,
} from '@aws-sdk/client-sqs';

/** What to do with a message after handling it. Day 11 adds a retry-with-delay outcome. */
export type Outcome = { action: 'delete' } | { action: 'keep' };
export const DELETE: Outcome = { action: 'delete' };
export const KEEP: Outcome = { action: 'keep' };

/** `receiveCount` is SQS's ApproximateReceiveCount: 1 on the first attempt. */
export type Handler = (message: Message, receiveCount: number) => Promise<Outcome>;

export type PollerOptions = {
  sqs: Pick<SQSClient, 'send'>;
  queueUrl: string;
  handle: Handler;
  concurrency?: number;
  signal: AbortSignal;
};

const SQS_MAX_BATCH = 10;

/**
 * Long-polls SQS and runs `handle` on up to `concurrency` messages at once, receiving more
 * as soon as a slot frees up. Resolves after `signal` aborts and in-flight messages finish.
 * A handler error leaves the message on the queue; SQS redelivers it after the visibility timeout.
 */
export async function runPoller({
  sqs,
  queueUrl,
  handle,
  concurrency = 10,
  signal,
}: PollerOptions) {
  const inFlight = new Set<Promise<void>>();

  async function process(message: Message): Promise<void> {
    try {
      const receiveCount = Number(message.Attributes?.ApproximateReceiveCount ?? 1);
      const outcome = await handle(message, receiveCount);
      if (outcome.action === 'delete') {
        await sqs.send(
          new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: message.ReceiptHandle }),
        );
      }
    } catch (err) {
      console.error(`message ${message.MessageId} failed; it will be redelivered`, err);
    }
  }

  while (!signal.aborted) {
    if (inFlight.size >= concurrency) {
      await Promise.race(inFlight);
      continue;
    }
    let messages: Message[];
    try {
      const result = await sqs.send(
        new ReceiveMessageCommand({
          QueueUrl: queueUrl,
          MaxNumberOfMessages: Math.min(SQS_MAX_BATCH, concurrency - inFlight.size),
          WaitTimeSeconds: 20, // long polling: one cheap request per 20s when idle
          MessageSystemAttributeNames: ['ApproximateReceiveCount'],
        }),
        { abortSignal: signal },
      );
      messages = result.Messages ?? [];
    } catch (err) {
      if (signal.aborted) break;
      console.error('SQS receive failed, retrying in 1s', err);
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }
    for (const message of messages) {
      const task: Promise<void> = process(message).finally(() => inFlight.delete(task));
      inFlight.add(task);
    }
  }
  await Promise.all(inFlight);
}
