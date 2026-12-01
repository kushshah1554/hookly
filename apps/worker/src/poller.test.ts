import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  ReceiveMessageCommand,
  type Message,
  type SQSClient,
} from '@aws-sdk/client-sqs';
import { describe, expect, it } from 'vitest';
import { DELETE, retryIn, runPoller, type Handler } from './poller.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** In-memory stand-in for SQS: hands out queued messages and records deletes and batch sizes. */
function fakeSqs(count: number, attributes: Record<string, string> = {}) {
  const queue: Message[] = Array.from({ length: count }, (_, i) => ({
    MessageId: `m${i}`,
    ReceiptHandle: `r${i}`,
    Body: `{"n":${i}}`,
    Attributes: attributes,
  }));
  const deleted: string[] = [];
  const delayed: [string, number][] = [];
  const batchSizes: number[] = [];
  const sqs = {
    send: async (command: unknown) => {
      if (command instanceof ReceiveMessageCommand) {
        batchSizes.push(command.input.MaxNumberOfMessages ?? 1);
        if (queue.length === 0) {
          await sleep(5); // stands in for the 20s long poll
          return { Messages: [] };
        }
        return { Messages: queue.splice(0, command.input.MaxNumberOfMessages ?? 1) };
      }
      if (command instanceof DeleteMessageCommand) deleted.push(command.input.ReceiptHandle ?? '');
      if (command instanceof ChangeMessageVisibilityCommand) {
        delayed.push([command.input.ReceiptHandle ?? '', command.input.VisibilityTimeout ?? -1]);
      }
      return {};
    },
  } as unknown as Pick<SQSClient, 'send'>;
  return { sqs, deleted, delayed, batchSizes };
}

/** Runs the poller until `done()` is true, then aborts and waits for it to finish. */
async function runUntil(
  sqs: Pick<SQSClient, 'send'>,
  handle: Handler,
  done: () => boolean,
  concurrency = 10,
) {
  const controller = new AbortController();
  const finished = runPoller({
    sqs,
    queueUrl: 'q',
    handle,
    concurrency,
    signal: controller.signal,
  });
  while (!done()) await sleep(2);
  controller.abort();
  await finished;
}

describe('runPoller', () => {
  it('processes every message, never more than `concurrency` at once', async () => {
    const { sqs, deleted, batchSizes } = fakeSqs(25);
    let running = 0;
    let maxRunning = 0;
    await runUntil(
      sqs,
      async () => {
        maxRunning = Math.max(maxRunning, ++running);
        await sleep(10);
        running--;
        return DELETE;
      },
      () => deleted.length === 25,
      3,
    );
    expect(maxRunning).toBe(3);
    expect(new Set(deleted).size).toBe(25);
    expect(Math.max(...batchSizes)).toBeLessThanOrEqual(3); // never asks for more than free slots
  });

  it('delays a retried message, and leaves one whose handler throws untouched', async () => {
    const { sqs, deleted, delayed } = fakeSqs(3);
    const seen: string[] = [];
    await runUntil(
      sqs,
      async (m) => {
        seen.push(m.MessageId ?? '');
        if (m.MessageId === 'm1') throw new Error('boom');
        return m.MessageId === 'm2' ? retryIn(120) : DELETE;
      },
      () => seen.length === 3,
    );
    await sleep(5);
    expect(deleted).toEqual(['r0']);
    expect(delayed).toEqual([['r2', 120]]);
  });

  it('passes ApproximateReceiveCount to the handler', async () => {
    const { sqs } = fakeSqs(1, { ApproximateReceiveCount: '4' });
    let count = 0;
    await runUntil(
      sqs,
      async (_m, receiveCount) => {
        count = receiveCount;
        return DELETE;
      },
      () => count > 0,
    );
    expect(count).toBe(4);
  });

  it('waits for in-flight messages to finish after abort', async () => {
    const { sqs, deleted } = fakeSqs(1);
    let started = false;
    await runUntil(
      sqs,
      async () => {
        started = true;
        await sleep(50);
        return DELETE;
      },
      () => started,
    );
    expect(deleted).toEqual(['r0']);
  });

  it('on abort, lets the current poll finish and processes what it returns', async () => {
    const controller = new AbortController();
    const deleted: string[] = [];
    let polls = 0;
    const sqs = {
      send: async (command: unknown) => {
        if (command instanceof ReceiveMessageCommand) {
          polls++;
          controller.abort(); // SIGTERM arrives mid-poll...
          await sleep(5);
          return { Messages: [{ MessageId: 'm0', ReceiptHandle: 'r0', Body: '{}' }] }; // ...which still returns a message
        }
        if (command instanceof DeleteMessageCommand)
          deleted.push(command.input.ReceiptHandle ?? '');
        return {};
      },
    } as unknown as Pick<SQSClient, 'send'>;
    await runPoller({ sqs, queueUrl: 'q', handle: async () => DELETE, signal: controller.signal });
    expect(polls).toBe(1);
    expect(deleted).toEqual(['r0']);
  });
});
