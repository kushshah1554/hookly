import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  ReceiveMessageCommand,
  type Message,
  type SQSClient,
} from '@aws-sdk/client-sqs';
import { logger } from '@hookly/shared';

/** What to do with a message after handling it: delete it, or make it reappear after a delay. */
export type Outcome = { action: 'delete' } | { action: 'retry'; delaySeconds: number };
export const DELETE: Outcome = { action: 'delete' };
export const retryIn = (delaySeconds: number): Outcome => ({ action: 'retry', delaySeconds });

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
 * as soon as a slot frees up. After `signal` aborts it stops receiving and resolves once the
 * current poll and every in-flight message finish.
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
      } else {
        // Backoff via visibility: the message stays on the queue, hidden until the next attempt is due.
        await sqs.send(
          new ChangeMessageVisibilityCommand({
            QueueUrl: queueUrl,
            ReceiptHandle: message.ReceiptHandle,
            VisibilityTimeout: outcome.delaySeconds,
          }),
        );
      }
    } catch (err) {
      logger.error({ err, messageId: message.MessageId }, 'message failed; it will be redelivered');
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
        // No abortSignal on purpose: SQS may already have handed messages to a cancelled receive,
        // hiding them for the visibility timeout and using up one of their attempts.
        // Shutdown waits for the poll to return (up to 20s) and processes what it brings.
      );
      messages = result.Messages ?? [];
    } catch (err) {
      if (signal.aborted) break;
      logger.error({ err }, 'SQS receive failed, retrying in 1s');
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
