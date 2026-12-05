import type { PrismaClient } from '@hookly/db';
import {
  checkWebhookUrl,
  logger,
  MAX_DELIVERY_ATTEMPTS,
  webhookHeaders,
  type UrlPolicy,
} from '@hookly/shared';
import { retryDelaySeconds } from './backoff.js';
import type { Deliver, DeliveryContext } from './handler.js';
import { metrics } from './metrics.js';
import { DELETE, retryIn } from './poller.js';

export const REQUEST_TIMEOUT_MS = 10_000;

type AttemptResult = { statusCode: number | null; error: string | null; durationMs: number };

function describeError(err: unknown, timeoutMs: number): string {
  if (err instanceof Error && err.name === 'TimeoutError') return `timeout after ${timeoutMs}ms`;
  const message = err instanceof Error ? err.message : String(err);
  // e.g. ECONNREFUSED, ENOTFOUND; one level deeper when every resolved address failed (AggregateError)
  const cause = (err as { cause?: { code?: string; errors?: { code?: string }[] } })?.cause;
  const code = cause?.code ?? cause?.errors?.[0]?.code;
  return `network error: ${code ?? message}`;
}

/** The JSON body receivers get. The event id doubles as their deduplication key. */
function webhookBody({ event }: DeliveryContext): string {
  return JSON.stringify({
    id: event.id,
    type: event.type,
    createdAt: event.createdAt,
    data: event.payload,
  });
}

export function createDeliver({
  db,
  urlPolicy,
  timeoutMs = REQUEST_TIMEOUT_MS,
  retryDelayScale = 1,
}: {
  db: PrismaClient;
  urlPolicy: UrlPolicy;
  timeoutMs?: number;
  /** Multiplies every backoff delay; shrink it to test the whole retry chain quickly. */
  retryDelayScale?: number;
}): Deliver {
  async function send(delivery: DeliveryContext): Promise<AttemptResult & { blocked: boolean }> {
    const { endpoint, event } = delivery;
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);

    // Re-check right before sending: the host's DNS may now point somewhere private.
    const check = await checkWebhookUrl(endpoint.url, urlPolicy);
    if (!check.ok) {
      return {
        statusCode: null,
        error: `blocked: url ${check.reason}`,
        durationMs: elapsed(),
        blocked: true,
      };
    }
    const rawBody = webhookBody(delivery);
    try {
      const res = await fetch(endpoint.url, {
        method: 'POST',
        headers: webhookHeaders({
          secret: endpoint.secret,
          rawBody,
          eventId: event.id,
          eventType: event.type,
        }),
        body: rawBody,
        redirect: 'manual', // following a redirect would skip the SSRF check
        signal: AbortSignal.timeout(timeoutMs),
      });
      await res.body?.cancel(); // only the status matters; don't download the response
      return {
        statusCode: res.status,
        error: res.ok ? null : `HTTP ${res.status}`,
        durationMs: elapsed(),
        blocked: false,
      };
    } catch (err) {
      return {
        statusCode: null,
        error: describeError(err, timeoutMs),
        durationMs: elapsed(),
        blocked: false,
      };
    }
  }

  return async (delivery, attempt) => {
    const log = logger.child({ eventId: delivery.eventId, deliveryId: delivery.id, attempt });
    if (delivery.endpoint.status === 'disabled') {
      await db.delivery.update({ where: { id: delivery.id }, data: { status: 'failed' } });
      log.warn(metrics({ DeliveryFailed: 1 }), 'endpoint disabled; marked failed without sending');
      return DELETE;
    }

    const { blocked, ...result } = await send(delivery);
    const succeeded =
      result.statusCode !== null && result.statusCode >= 200 && result.statusCode < 300;
    const gone = result.statusCode === 410; // receiver says this endpoint no longer exists
    const final = succeeded || gone || blocked;
    // ApproximateReceiveCount can overcount (a crashed handler still counts), never undercount.
    const exhausted = !final && attempt >= MAX_DELIVERY_ATTEMPTS;

    await db.$transaction([
      db.deliveryAttempt.create({
        data: { deliveryId: delivery.id, attemptNo: attempt, ...result },
      }),
      db.delivery.update({
        where: { id: delivery.id },
        data: {
          attemptCount: { increment: 1 },
          ...(succeeded && { status: 'succeeded', deliveredAt: new Date() }),
          ...((gone || blocked || exhausted) && { status: 'failed' }),
        },
      }),
      ...(gone
        ? [
            db.endpoint.update({
              where: { id: delivery.endpoint.id },
              data: { status: 'disabled' },
            }),
          ]
        : []),
    ]);

    // After the last attempt the message is released at once, and SQS moves it to the DLQ
    // on its next receive (receive count > maxReceiveCount), where it waits for a replay.
    const outcome = final
      ? DELETE
      : retryIn(exhausted ? 0 : retryDelaySeconds(attempt + 1, retryDelayScale));

    const failed = gone || blocked || exhausted;
    const fields = {
      statusCode: result.statusCode,
      durationMs: result.durationMs,
      error: result.error,
      ...(outcome.action === 'retry' && !exhausted && { retryInSeconds: outcome.delaySeconds }),
      ...metrics({
        DeliverySucceeded: succeeded ? 1 : 0,
        DeliveryFailed: failed ? 1 : 0,
        DeliveryLatency: result.durationMs,
      }),
    };
    if (succeeded) log.info(fields, 'delivered');
    else if (gone) log.warn(fields, 'receiver answered 410; endpoint disabled, delivery failed');
    else if (blocked) log.warn(fields, 'url blocked; delivery failed');
    else if (exhausted) log.warn(fields, 'out of attempts; delivery failed, message moving to DLQ');
    else log.info(fields, 'attempt failed; will retry');
    return outcome;
  };
}
