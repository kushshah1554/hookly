import { Router } from 'express';
import { z } from 'zod';
import type { Endpoint, PrismaClient } from '@hookly/db';
import {
  checkWebhookUrl,
  createEndpointSchema,
  generateEndpointSecret,
  updateEndpointSchema,
  type UrlPolicy,
} from '@hookly/shared';
import { HttpError, parse } from './http.js';

const idParam = z.uuid();

// The secret is returned only when the caller needs it: on create and on a single GET.
const toPublic = ({ secret: _secret, appId: _appId, ...rest }: Endpoint) => rest;

export function endpointsRouter(db: PrismaClient, urlPolicy: UrlPolicy) {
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

  router.delete('/:id', async (req, res) => {
    const existing = await findOwned(res.locals.app.id, req.params.id);
    await db.endpoint.delete({ where: { id: existing.id } });
    res.status(204).end();
  });

  return router;
}
