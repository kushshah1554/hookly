import { randomUUID } from 'node:crypto';
import type { Message } from '@aws-sdk/client-sqs';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrisma } from '@hookly/db';
import { createDelivery, truncateAll } from '../../../test/fixtures.js';
import { testDatabaseUrl } from '../../../test/load-env.js';
import { createHandler, type Deliver } from './handler.js';
import { DELETE, retryIn } from './poller.js';

const db = createPrisma(testDatabaseUrl());
afterAll(() => db.$disconnect());
beforeEach(() => truncateAll(db));

const message = (body: string): Message => ({ MessageId: 'm1', ReceiptHandle: 'r1', Body: body });
const forDelivery = (deliveryId: string) => message(JSON.stringify({ deliveryId }));

describe('worker message handler', () => {
  it('loads the delivery with its event and endpoint and passes it to deliver', async () => {
    const delivery = await createDelivery(db);
    const deliver = vi.fn<Deliver>(async () => retryIn(30));
    const outcome = await createHandler({ db, deliver })(forDelivery(delivery.id), 3);

    expect(outcome).toEqual(retryIn(30));
    expect(deliver).toHaveBeenCalledOnce();
    const [loaded, attempt] = deliver.mock.calls[0]!;
    expect(attempt).toBe(3);
    expect(loaded.id).toBe(delivery.id);
    expect(loaded.event.payload).toEqual({ n: 1 });
    expect(loaded.endpoint.secret).toBe('whsec_test');
  });

  it.each(['succeeded', 'failed'] as const)(
    'deletes a duplicate message for an already %s delivery without delivering',
    async (status) => {
      const delivery = await createDelivery(db, { status });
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
