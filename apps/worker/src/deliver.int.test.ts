import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPrisma } from '@hookly/db';
import { verify } from '@hookly/shared';
import { createDelivery, truncateAll } from '../../../test/fixtures.js';
import { testDatabaseUrl } from '../../../test/load-env.js';
import { createDeliver } from './deliver.js';
import { DELETE } from './poller.js';

const db = createPrisma(testDatabaseUrl());
type Received = { path: string; headers: IncomingMessage['headers']; body: string };
let received: Received[] = [];
let server: Server;
let base: string;

// A receiver whose behaviour depends on the path.
beforeAll(() => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      received.push({
        path: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString(),
      });
      if (req.url === '/ok') return void res.writeHead(200).end('thanks');
      if (req.url === '/fail') return void res.writeHead(500).end();
      if (req.url === '/gone') return void res.writeHead(410).end();
      if (req.url === '/redirect') return void res.writeHead(302, { location: '/ok' }).end();
      if (req.url === '/slow') return void setTimeout(() => res.writeHead(200).end(), 500);
      res.writeHead(404).end();
    });
  }).listen(0);
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  server.close();
  await db.$disconnect();
});
beforeEach(async () => {
  received = [];
  await truncateAll(db);
});

const deliver = createDeliver({
  db,
  urlPolicy: { allowHttp: true, allowPrivateHosts: ['localhost'] },
  timeoutMs: 200,
});
const isRetry = expect.objectContaining({ action: 'retry' });

async function reload(id: string) {
  const delivery = await db.delivery.findUniqueOrThrow({
    where: { id },
    include: { attempts: true, endpoint: true },
  });
  return { ...delivery, attempt: delivery.attempts[0] };
}

describe('deliver', () => {
  it('POSTs a signed payload and marks a 2xx as succeeded', async () => {
    const d = await createDelivery(db, { url: `${base}/ok` });
    expect(await deliver(d, 1)).toBe(DELETE);

    const [req] = received;
    expect(req?.headers['hookly-event-id']).toBe(d.event.id);
    expect(req?.headers['hookly-event-type']).toBe('order.created');
    expect(req?.headers['content-type']).toBe('application/json');
    expect(verify('whsec_test', req!.body, req!.headers['hookly-signature'] as string)).toBe(true);
    expect(JSON.parse(req!.body)).toEqual({
      id: d.event.id,
      type: 'order.created',
      createdAt: d.event.createdAt.toISOString(),
      data: { n: 1 },
    });

    const after = await reload(d.id);
    expect(after.status).toBe('succeeded');
    expect(after.deliveredAt).toBeInstanceOf(Date);
    expect(after.attemptCount).toBe(1);
    expect(after.attempt).toMatchObject({ attemptNo: 1, statusCode: 200, error: null });
    expect(after.attempt!.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('records a 500 and keeps the message for a retry', async () => {
    const d = await createDelivery(db, { url: `${base}/fail` });
    // Attempt 2 failed, so attempt 3 is due in 2 minutes ±20%.
    const outcome = await deliver(d, 2);
    expect(outcome).toMatchObject({ action: 'retry' });
    const delay = (outcome as { delaySeconds: number }).delaySeconds;
    expect(delay).toBeGreaterThanOrEqual(96);
    expect(delay).toBeLessThanOrEqual(144);
    const after = await reload(d.id);
    expect(after.status).toBe('queued');
    expect(after.attemptCount).toBe(1);
    expect(after.attempt).toMatchObject({ attemptNo: 2, statusCode: 500, error: 'HTTP 500' });
  });

  it('treats a timeout as a failure', async () => {
    const d = await createDelivery(db, { url: `${base}/slow` });
    expect(await deliver(d, 1)).toEqual(isRetry);
    expect((await reload(d.id)).attempt).toMatchObject({
      statusCode: null,
      error: 'timeout after 200ms',
    });
  });

  it('treats a network error as a failure', async () => {
    // A port that was just free is (almost certainly) still closed.
    const probe = createServer().listen(0);
    const closedPort = (probe.address() as AddressInfo).port;
    probe.close();
    const d = await createDelivery(db, { url: `http://localhost:${closedPort}/hook` });
    expect(await deliver(d, 1)).toEqual(isRetry);
    expect((await reload(d.id)).attempt).toMatchObject({
      statusCode: null,
      error: 'network error: ECONNREFUSED',
    });
  });

  it('does not follow redirects', async () => {
    const d = await createDelivery(db, { url: `${base}/redirect` });
    expect(await deliver(d, 1)).toEqual(isRetry);
    expect(received.map((r) => r.path)).toEqual(['/redirect']);
    expect((await reload(d.id)).attempt).toMatchObject({ statusCode: 302, error: 'HTTP 302' });
  });

  it('disables the endpoint and fails the delivery on 410 Gone', async () => {
    const d = await createDelivery(db, { url: `${base}/gone` });
    expect(await deliver(d, 1)).toBe(DELETE);
    const after = await reload(d.id);
    expect(after.status).toBe('failed');
    expect(after.endpoint.status).toBe('disabled');
    expect(after.attempt).toMatchObject({ statusCode: 410 });
  });

  it('fails without sending when the endpoint is disabled', async () => {
    const d = await createDelivery(db, { url: `${base}/ok`, endpointStatus: 'disabled' });
    expect(await deliver(d, 1)).toBe(DELETE);
    expect(received).toHaveLength(0);
    expect((await reload(d.id)).status).toBe('failed');
  });

  it('blocks a URL that now resolves to a private address', async () => {
    const d = await createDelivery(db, { url: 'http://10.0.0.1/hook' });
    expect(await deliver(d, 1)).toBe(DELETE);
    const after = await reload(d.id);
    expect(after.status).toBe('failed');
    expect(after.attempt?.error).toMatch(/^blocked: url resolves to a private/);
  });
});

describe('deliver on the last attempt', () => {
  it('marks the delivery failed and releases the message for the DLQ', async () => {
    const d = await createDelivery(db, { url: `${base}/fail` });
    expect(await deliver(d, 8)).toEqual({ action: 'retry', delaySeconds: 0 });
    const after = await reload(d.id);
    expect(after.status).toBe('failed');
    expect(after.attempt).toMatchObject({ attemptNo: 8, statusCode: 500 });
  });

  it('still counts a success on the last attempt', async () => {
    const d = await createDelivery(db, { url: `${base}/ok` });
    expect(await deliver(d, 8)).toBe(DELETE);
    expect((await reload(d.id)).status).toBe('succeeded');
  });
});
