import { SendMessageBatchCommand, type SQSClient } from '@aws-sdk/client-sqs';
import type { Prisma, PrismaClient } from '@hookly/db';
import { logger, type DeliveryMessage } from '@hookly/shared';

export type QueueDeps = { db: PrismaClient; sqs: SQSClient; queueUrl: string };

const SQS_BATCH_SIZE = 10;

/** Sends one message per delivery, then marks the sent ones queued. Unsent ones stay pending for the sweeper. */
export async function enqueueDeliveries(
  { db, sqs, queueUrl }: QueueDeps,
  deliveryIds: string[],
): Promise<number> {
  const sent: string[] = [];
  for (let i = 0; i < deliveryIds.length; i += SQS_BATCH_SIZE) {
    const batch = deliveryIds.slice(i, i + SQS_BATCH_SIZE);
    const result = await sqs.send(
      new SendMessageBatchCommand({
        QueueUrl: queueUrl,
        Entries: batch.map((deliveryId) => ({
          Id: deliveryId,
          MessageBody: JSON.stringify({ deliveryId } satisfies DeliveryMessage),
        })),
      }),
    );
    for (const s of result.Successful ?? []) if (s.Id) sent.push(s.Id);
    for (const f of result.Failed ?? [])
      logger.error({ deliveryId: f.Id, failure: f }, 'SQS send failed');
  }
  // Only pending -> queued: the worker may already have delivered it.
  await db.delivery.updateMany({
    where: { id: { in: sent }, status: 'pending' },
    data: { status: 'queued' },
  });
  return sent.length;
}

/**
 * Replay: flips matching failed deliveries back to pending and enqueues a fresh message for each.
 * Reads from PostgreSQL, the source of truth; the old DLQ message is left alone (it is only an alarm signal).
 * One UPDATE ... RETURNING, so two concurrent replays can't both enqueue the same delivery.
 * If the send fails the deliveries stay pending and the sweeper enqueues them.
 */
export async function replayFailed(
  deps: QueueDeps,
  where: Prisma.DeliveryWhereInput,
): Promise<string[]> {
  const reset = await deps.db.delivery.updateManyAndReturn({
    where: { ...where, status: 'failed' },
    data: { status: 'pending' },
    select: { id: true },
  });
  const ids = reset.map((d) => d.id);
  await enqueueDeliveries(deps, ids).catch((err: unknown) =>
    logger.error({ err, deliveryIds: ids }, 'enqueue failed; sweeper will retry'),
  );
  return ids;
}
