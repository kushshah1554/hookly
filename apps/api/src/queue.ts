import { SendMessageBatchCommand, type SQSClient } from '@aws-sdk/client-sqs';
import type { PrismaClient } from '@hookly/db';
import type { DeliveryMessage } from '@hookly/shared';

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
    for (const f of result.Failed ?? []) console.error('SQS send failed', f);
  }
  // Only pending -> queued: the worker may already have delivered it.
  await db.delivery.updateMany({
    where: { id: { in: sent }, status: 'pending' },
    data: { status: 'queued' },
  });
  return sent.length;
}
