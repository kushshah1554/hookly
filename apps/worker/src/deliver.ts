import type { PrismaClient } from '@hookly/db';
import { checkWebhookUrl, webhookHeaders, type UrlPolicy } from '@hookly/shared';
import type { Deliver, DeliveryContext } from './handler.js';
import { DELETE, KEEP } from './poller.js';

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
}: {
  db: PrismaClient;
  urlPolicy: UrlPolicy;
  timeoutMs?: number;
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
    if (delivery.endpoint.status === 'disabled') {
      await db.delivery.update({ where: { id: delivery.id }, data: { status: 'failed' } });
      console.info(`delivery ${delivery.id}: endpoint disabled, marked failed without sending`);
      return DELETE;
    }

    const { blocked, ...result } = await send(delivery);
    const succeeded =
      result.statusCode !== null && result.statusCode >= 200 && result.statusCode < 300;
    const gone = result.statusCode === 410; // receiver says this endpoint no longer exists
    const final = succeeded || gone || blocked;

    await db.$transaction([
      db.deliveryAttempt.create({
        data: { deliveryId: delivery.id, attemptNo: attempt, ...result },
      }),
      db.delivery.update({
        where: { id: delivery.id },
        data: {
          attemptCount: { increment: 1 },
          ...(succeeded && { status: 'succeeded', deliveredAt: new Date() }),
          ...((gone || blocked) && { status: 'failed' }),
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

    console.info(
      `delivery ${delivery.id} attempt ${attempt}: ${result.statusCode ?? '-'} in ${result.durationMs}ms` +
        (result.error ? ` (${result.error})` : '') +
        (gone ? '; endpoint disabled' : ''),
    );
    // shortcut: a failure just waits out the visibility timeout; Day 11 adds backoff and marks the last attempt failed.
    return final ? DELETE : KEEP;
  };
}
