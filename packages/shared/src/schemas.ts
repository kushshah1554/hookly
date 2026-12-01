import { z } from 'zod';

const eventType = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_.-]+$/, 'letters, digits, ".", "_" and "-" only');

const eventTypes = z
  .array(eventType)
  .min(1)
  .max(100)
  .transform((types) => [...new Set(types)]);

export const createEndpointSchema = z.strictObject({
  url: z.string().max(2048),
  eventTypes,
});

export const updateEndpointSchema = z
  .strictObject({
    url: z.string().max(2048).optional(),
    eventTypes: eventTypes.optional(),
    status: z.enum(['active', 'disabled']).optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'provide at least one field');

export type CreateEndpointInput = z.infer<typeof createEndpointSchema>;
export type UpdateEndpointInput = z.infer<typeof updateEndpointSchema>;

export const publishEventSchema = z.strictObject({
  type: eventType,
  payload: z.record(z.string(), z.json()),
});

/** Query string for GET /events. `status` matches events with at least one delivery in that status. */
export const listEventsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(200).optional(),
  type: eventType.optional(),
  status: z.enum(['pending', 'queued', 'succeeded', 'failed']).optional(),
});

export const idempotencyKeySchema = z.string().trim().min(1).max(255);

/** Body of every SQS delivery message; the worker loads everything else from PostgreSQL. */
export const deliveryMessageSchema = z.object({ deliveryId: z.uuid() });
export type DeliveryMessage = z.infer<typeof deliveryMessageSchema>;

export type PublishEventInput = z.infer<typeof publishEventSchema>;

/** Delivery attempts before giving up. Also the queue's redrive maxReceiveCount, so SQS dead-letters after the last one. */
export const MAX_DELIVERY_ATTEMPTS = 8;
