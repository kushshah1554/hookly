import { randomUUID } from 'node:crypto';
import type { DeliveryStatus, EndpointStatus, PrismaClient } from '../packages/db/src/index.js';

export const truncateAll = (db: PrismaClient) =>
  db.$executeRawUnsafe('TRUNCATE apps, endpoints, events, deliveries, delivery_attempts CASCADE');

/** Creates an app, endpoint, event, and one delivery between them; returns the delivery with both loaded. */
export async function createDelivery(
  db: PrismaClient,
  {
    url = 'https://1.1.1.1/a',
    status = 'queued',
    endpointStatus = 'active',
  }: { url?: string; status?: DeliveryStatus; endpointStatus?: EndpointStatus } = {},
) {
  const app = await db.app.create({
    data: { name: 'A', apiKeyHash: randomUUID(), apiKeyPrefix: 'hk_test' },
  });
  const endpoint = await db.endpoint.create({
    data: {
      appId: app.id,
      url,
      secret: 'whsec_test',
      eventTypes: ['order.created'],
      status: endpointStatus,
    },
  });
  const event = await db.event.create({
    data: { appId: app.id, type: 'order.created', payload: { n: 1 }, idempotencyKey: randomUUID() },
  });
  return db.delivery.create({
    data: { eventId: event.id, endpointId: endpoint.id, status },
    include: { event: true, endpoint: true },
  });
}
