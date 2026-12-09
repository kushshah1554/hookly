import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { Endpoint } from '@hookly/db';
import {
  checkWebhookUrl,
  createEndpointSchema,
  generateEndpointSecret,
  logger,
  updateEndpointSchema,
  type UrlPolicy,
} from '@hookly/shared';
import { HttpError, parse } from './http.js';
import { enqueueDeliveries, replayFailed, type QueueDeps } from './queue.js';

const idParam = z.uuid();

// The secret is returned only when the caller needs it: on create and on a single GET.
const toPublic = ({ secret: _secret, appId: _appId, ...rest }: Endpoint) => rest;

export function endpointsRouter(deps: QueueDeps, urlPolicy: UrlPolicy) {
  const { db } = deps;
  const router = Router();

  async function validUrl(raw: string): Promise<string> {
    const check = await checkWebhookUrl(raw, urlPolicy);
    if (!check.ok) throw new HttpError(400, 'invalid_url', `url ${check.reason}`);
    return check.url;
  }

  async function findOwned(appId: string, rawId: string): Promise<Endpoint> {
    const id = idParam.safeParse(rawId);
    const endpoint = id.success && (await db.endpoint.findFirst({ where: { id: id.data, appId } }));
    if (!endpoint) throw new HttpError(404, 'not_found', 'endpoint not found');
    return endpoint;
  }

  router.post('/', async (req, res) => {
    const body = parse(createEndpointSchema, req.body);
    const endpoint = await db.endpoint.create({
      data: {
        appId: res.locals.app.id,
        url: await validUrl(body.url),
        eventTypes: body.eventTypes,
        secret: generateEndpointSecret(),
      },
    });
    res.status(201).json({ ...toPublic(endpoint), secret: endpoint.secret });
  });

  router.get('/', async (_req, res) => {
    const endpoints = await db.endpoint.findMany({
      where: { appId: res.locals.app.id },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ data: endpoints.map(toPublic) });
  });

  router.get('/:id', async (req, res) => {
    const endpoint = await findOwned(res.locals.app.id, req.params.id);
    res.json({ ...toPublic(endpoint), secret: endpoint.secret });
  });

  router.patch('/:id', async (req, res) => {
    const existing = await findOwned(res.locals.app.id, req.params.id);
    const body = parse(updateEndpointSchema, req.body);
    const endpoint = await db.endpoint.update({
      where: { id: existing.id },
      data: {
        ...(body.url !== undefined && { url: await validUrl(body.url) }),
        ...(body.eventTypes && { eventTypes: body.eventTypes }),
        ...(body.status && { status: body.status }),
      },
    });
    res.json(toPublic(endpoint));
  });

  // New signing secret; the old one stops working at once. Deliveries the receiver rejects (401)
  // in the meantime are retried, so nothing is lost while it switches to the new secret.
  // shortcut: no overlap window; sign with old and new for a while (verify already accepts several v1=) if receivers need zero 401s.
  router.post('/:id/rotate-secret', async (req, res) => {
    const existing = await findOwned(res.locals.app.id, req.params.id);
    const endpoint = await db.endpoint.update({
      where: { id: existing.id },
      data: { secret: generateEndpointSecret() },
    });
    res.json({ ...toPublic(endpoint), secret: endpoint.secret });
  });

  // Sends a `hookly.test` event to this one endpoint only, whatever event types it subscribes to.
  router.post('/:id/test', async (req, res) => {
    const endpoint = await findOwned(res.locals.app.id, req.params.id);
    if (endpoint.status === 'disabled') {
      throw new HttpError(
        409,
        'endpoint_disabled',
        'enable the endpoint before sending a test event',
      );
    }
    const { event, delivery } = await db.$transaction(async (tx) => {
      const event = await tx.event.create({
        data: {
          appId: endpoint.appId,
          type: 'hookly.test',
          payload: { message: 'Test event from Hookly' },
          idempotencyKey: `test_${randomUUID()}`,
        },
      });
      const delivery = await tx.delivery.create({
        data: { eventId: event.id, endpointId: endpoint.id },
      });
      return { event, delivery };
    });
    // Committed: if the send fails the delivery stays pending and the sweeper sends it.
    await enqueueDeliveries(deps, [delivery.id]).catch((err: unknown) =>
      logger.error(
        { err, eventId: event.id, deliveryId: delivery.id },
        'enqueue failed; sweeper will retry',
      ),
    );
    res.status(202).json({ id: event.id });
  });

  // Bulk replay after a receiver's outage ends: every failed delivery of this endpoint.
  router.post('/:id/replay-failed', async (req, res) => {
    const endpoint = await findOwned(res.locals.app.id, req.params.id);
    if (endpoint.status === 'disabled') {
      throw new HttpError(409, 'endpoint_disabled', 'enable the endpoint before replaying');
    }
    // shortcut: one request enqueues them all (10 per SQS call); move to a background job if counts reach tens of thousands.
    const ids = await replayFailed(deps, { endpointId: endpoint.id });
    res.status(202).json({ replayed: ids.length });
  });

  router.delete('/:id', async (req, res) => {
    const existing = await findOwned(res.locals.app.id, req.params.id);
    await db.endpoint.delete({ where: { id: existing.id } });
    res.status(204).end();
  });

  return router;
}
