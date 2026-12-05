import { Router } from 'express';
import { z } from 'zod';
import { PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { Prisma, type Event } from '@hookly/db';
import {
  idempotencyKeySchema,
  listEventsQuerySchema,
  logger,
  publishEventSchema,
} from '@hookly/shared';
import { HttpError, parse } from './http.js';
import { enqueueDeliveries, type QueueDeps } from './queue.js';

export type EventsDeps = QueueDeps & { s3: S3Client; payloadBucket: string };

// Opaque cursor: the (createdAt, id) of the last event on the previous page.
const cursorSchema = z.tuple([z.iso.datetime(), z.uuid()]);
const encodeCursor = (e: Pick<Event, 'createdAt' | 'id'>) =>
  Buffer.from(JSON.stringify([e.createdAt.toISOString(), e.id])).toString('base64url');
function decodeCursor(raw: string): { createdAt: Date; id: string } {
  try {
    const [createdAt, id] = cursorSchema.parse(
      JSON.parse(Buffer.from(raw, 'base64url').toString()),
    );
    return { createdAt: new Date(createdAt), id };
  } catch {
    throw new HttpError(400, 'invalid_cursor', 'cursor is invalid');
  }
}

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

  // Newest first. Keyset pagination on (createdAt, id): stable while new events arrive, unlike OFFSET.
  router.get('/', async (req, res) => {
    const { limit, cursor, type, status } = parse(listEventsQuerySchema, req.query, 'query');
    const after = cursor ? decodeCursor(cursor) : undefined;
    const events = await db.event.findMany({
      where: {
        appId: res.locals.app.id,
        ...(type && { type }),
        ...(status && { deliveries: { some: { status } } }),
        ...(after && {
          OR: [
            { createdAt: { lt: after.createdAt } },
            { createdAt: after.createdAt, id: { lt: after.id } },
          ],
        }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1, // one extra tells us whether there is a next page
      select: {
        id: true,
        type: true,
        createdAt: true,
        deliveries: { select: { id: true, endpointId: true, status: true, attemptCount: true } },
      },
    });
    const page = events.slice(0, limit);
    const last = page.at(-1);
    res.json({ data: page, nextCursor: events.length > limit && last ? encodeCursor(last) : null });
  });

  router.get('/:id', async (req, res) => {
    const id = z.uuid().safeParse(req.params.id);
    const event =
      id.success &&
      (await db.event.findFirst({
        where: { id: id.data, appId: res.locals.app.id },
        omit: { appId: true },
        include: {
          deliveries: {
            orderBy: { createdAt: 'asc' },
            include: {
              endpoint: { select: { id: true, url: true } },
              // By time: a replay starts attemptNo at 1 again.
              attempts: { orderBy: [{ createdAt: 'asc' }, { attemptNo: 'asc' }] },
            },
          },
        },
      }));
    if (!event) throw new HttpError(404, 'not_found', 'event not found');
    res.json(event);
  });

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
    const eventId = created.event.id;
    if (queued.status === 'rejected')
      logger.error({ err: queued.reason, eventId }, 'enqueue failed; sweeper will retry');
    if (archived.status === 'rejected')
      logger.error({ err: archived.reason, eventId }, 'S3 archive failed');

    res.status(202).json({ id: created.event.id });
  });

  return router;
}
