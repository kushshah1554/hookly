import { randomUUID } from 'node:crypto';
import type { Message } from '@aws-sdk/client-sqs';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrisma } from '@hookly/db';
import { testDatabaseUrl } from '../../../test/load-env.js';
import { createHandler, type Deliver } from './handler.js';
import { DELETE, KEEP } from './poller.js';

const db = createPrisma(testDatabaseUrl());
afterAll(() => db.$disconnect());
beforeEach(async () => {
  await db.$executeRawUnsafe(
    'TRUNCATE apps, endpoints, events, deliveries, delivery_attempts CASCADE',
  );
});

const message = (body: string): Message => ({ MessageId: 'm1', ReceiptHandle: 'r1', Body: body });
const forDelivery = (deliveryId: string) => message(JSON.stringify({ deliveryId }));

async function createDelivery(status: 'pending' | 'queued' | 'succeeded' | 'failed' = 'queued') {
  const app = await db.app.create({
    data: { name: 'A', apiKeyHash: randomUUID(), apiKeyPrefix: 'hk_test' },
  });
  const endpoint = await db.endpoint.create({
    data: {
      appId: app.id,
      url: 'https://1.1.1.1/a',
      secret: 'whsec_x',
      eventTypes: ['order.created'],
    },
  });
  const event = await db.event.create({
    data: { appId: app.id, type: 'order.created', payload: { n: 1 }, idempotencyKey: randomUUID() },
  });
  return db.delivery.create({ data: { eventId: event.id, endpointId: endpoint.id, status } });
}

describe('worker message handler', () => {
  it('loads the delivery with its event and endpoint and passes it to deliver', async () => {
    const delivery = await createDelivery('queued');
    const deliver = vi.fn<Deliver>(async () => KEEP);
    const outcome = await createHandler({ db, deliver })(forDelivery(delivery.id), 3);

    expect(outcome).toBe(KEEP);
    expect(deliver).toHaveBeenCalledOnce();
    const [loaded, attempt] = deliver.mock.calls[0]!;
    expect(attempt).toBe(3);
    expect(loaded.id).toBe(delivery.id);
    expect(loaded.event.payload).toEqual({ n: 1 });
    expect(loaded.endpoint.secret).toBe('whsec_x');
  });

  it.each(['succeeded', 'failed'] as const)(
    'deletes a duplicate message for an already %s delivery without delivering',
    async (status) => {
      const delivery = await createDelivery(status);
      const deliver = vi.fn<Deliver>();
      expect(await createHandler({ db, deliver })(forDelivery(delivery.id), 2)).toBe(DELETE);
      expect(deliver).not.toHaveBeenCalled();
    },
  );

  it('deletes a message whose delivery no longer exists', async () => {
    const deliver = vi.fn<Deliver>();
    expect(await createHandler({ db, deliver })(forDelivery(randomUUID()), 1)).toBe(DELETE);
    expect(deliver).not.toHaveBeenCalled();
  });

  it.each(['not json', '{}', '{"deliveryId":"not-a-uuid"}'])(
    'deletes malformed message %j',
    async (body) => {
      const deliver = vi.fn<Deliver>();
      expect(await createHandler({ db, deliver })(message(body), 1)).toBe(DELETE);
      expect(deliver).not.toHaveBeenCalled();
    },
  );
});
