import { Router } from 'express';
import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { Prisma, type Event } from '@hookly/db';
import { idempotencyKeySchema, publishEventSchema } from '@hookly/shared';
import { HttpError, parse } from './http.js';
import { enqueueDeliveries, type QueueDeps } from './queue.js';

export type EventsDeps = QueueDeps & { s3: S3Client; payloadBucket: string };

export function eventsRouter(deps: EventsDeps) {
  const { db, s3, payloadBucket } = deps;
  const router = Router();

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
      enqueueDeliveries(deps, created.deliveryIds),
      archive(created.event),
    ]);
    if (queued.status === 'rejected') console.error('enqueue failed', queued.reason);
    if (archived.status === 'rejected') console.error('S3 archive failed', archived.reason);

    res.status(202).json({ id: created.event.id });
  });

  return router;
}
