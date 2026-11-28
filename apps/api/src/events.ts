import { Router } from 'express';
import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { SendMessageBatchCommand, type SQSClient } from '@aws-sdk/client-sqs';
import { Prisma, type Event, type PrismaClient } from '@hookly/db';
import { idempotencyKeySchema, publishEventSchema, type DeliveryMessage } from '@hookly/shared';
import { HttpError, parse } from './http.js';

export type EventsDeps = {
  db: PrismaClient;
  sqs: SQSClient;
  s3: S3Client;
  queueUrl: string;
  payloadBucket: string;
};

const SQS_BATCH_SIZE = 10;

export function eventsRouter({ db, sqs, s3, queueUrl, payloadBucket }: EventsDeps) {
  const router = Router();

  /** Sends one message per delivery, then marks the sent ones queued. Unsent ones stay pending for the sweeper. */
  async function enqueue(deliveryIds: string[]): Promise<void> {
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
  }

  async function archive(event: Event): Promise<void> {
    const date = event.createdAt.toISOString().slice(0, 10);
    await s3.send(
      new PutObjectCommand({
        Bucket: payloadBucket,
        Key: `events/${event.appId}/${date}/${event.id}.json`,
        Body: JSON.stringify(event.payload),
        ContentType: 'application/json',
      }),
    );
  }

  router.post('/', async (req, res) => {
    const keyResult = idempotencyKeySchema.safeParse(req.get('idempotency-key'));
    if (!keyResult.success) {
      throw new HttpError(400, 'missing_idempotency_key', 'Idempotency-Key header is required');
    }
    const idempotencyKey = keyResult.data;
    const { type, payload } = parse(publishEventSchema, req.body);
    const appId = res.locals.app.id;

    let created: { event: Event; deliveryIds: string[] };
    try {
      created = await db.$transaction(async (tx) => {
        const event = await tx.event.create({ data: { appId, type, payload, idempotencyKey } });
        const endpoints = await tx.endpoint.findMany({
          where: { appId, status: 'active', eventTypes: { has: type } },
          select: { id: true },
        });
        const deliveries = await tx.delivery.createManyAndReturn({
          data: endpoints.map((e) => ({ eventId: event.id, endpointId: e.id })),
          select: { id: true },
        });
        return { event, deliveryIds: deliveries.map((d) => d.id) };
      });
    } catch (err) {
      // Same key already used (also covers two concurrent requests racing): return the original.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const original = await db.event.findUniqueOrThrow({
          where: { appId_idempotencyKey: { appId, idempotencyKey } },
        });
        res.status(202).json({ id: original.id });
        return;
      }
      throw err;
    }

    // The event is committed, so failures here must not fail the request:
    // unsent deliveries stay pending and the sweeper re-enqueues them.
    // shortcut: a failed S3 archive is only logged; add a retry if the archive becomes load-bearing.
    const [queued, archived] = await Promise.allSettled([
      enqueue(created.deliveryIds),
      archive(created.event),
    ]);
    if (queued.status === 'rejected') console.error('enqueue failed', queued.reason);
    if (archived.status === 'rejected') console.error('S3 archive failed', archived.reason);

    res.status(202).json({ id: created.event.id });
  });

  return router;
}
