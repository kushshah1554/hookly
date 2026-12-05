import type { Delivery, Endpoint, Event, PrismaClient } from '@hookly/db';
import { deliveryMessageSchema, logger } from '@hookly/shared';
import { DELETE, type Handler, type Outcome } from './poller.js';

export type DeliveryContext = Delivery & { event: Event; endpoint: Endpoint };
export type Deliver = (delivery: DeliveryContext, attempt: number) => Promise<Outcome>;

function parseJson(text: string | undefined): unknown {
  try {
    return JSON.parse(text ?? '');
  } catch {
    return undefined;
  }
}

/** Loads the delivery a message points to and hands it to `deliver`, unless there is nothing to do. */
export function createHandler({ db, deliver }: { db: PrismaClient; deliver: Deliver }): Handler {
  return async (message, receiveCount) => {
    const parsed = deliveryMessageSchema.safeParse(parseJson(message.Body));
    if (!parsed.success) {
      // Can never succeed, so retrying would only delay it to the DLQ for hours.
      logger.error(
        { messageId: message.MessageId, body: message.Body },
        'dropping malformed message',
      );
      return DELETE;
    }
    const { deliveryId } = parsed.data;
    const delivery = await db.delivery.findUnique({
      where: { id: deliveryId },
      include: { event: true, endpoint: true },
    });
    if (!delivery) {
      logger.warn({ deliveryId }, 'delivery not found (endpoint or app deleted); dropping message');
      return DELETE;
    }
    // SQS is at-least-once: a duplicate message for a finished delivery must not send again.
    // (Replay resets a failed delivery's status before re-enqueueing, so "failed" here is a duplicate too.)
    if (delivery.status === 'succeeded' || delivery.status === 'failed') {
      logger.info(
        { eventId: delivery.eventId, deliveryId, attempt: receiveCount, status: delivery.status },
        'delivery already finished; deleting duplicate message',
      );
      return DELETE;
    }
    return deliver(delivery, receiveCount);
  };
}
