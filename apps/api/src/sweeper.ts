import { logger } from '@hookly/shared';
import { deleteExpiredSessions } from './auth.js';
import { enqueueDeliveries, type QueueDeps } from './queue.js';

export const SWEEP_INTERVAL_MS = 30_000;
export const STUCK_AFTER_MS = 60_000;
const SWEEP_BATCH = 500;

/**
 * Re-enqueues deliveries stuck in pending (the SQS send after commit failed or the API crashed).
 * Two API instances may both sweep the same row; that only means a duplicate message, which
 * at-least-once delivery already allows for.
 */
export async function sweepOnce(deps: QueueDeps, now = new Date()): Promise<number> {
  const stuck = await deps.db.delivery.findMany({
    where: { status: 'pending', createdAt: { lt: new Date(now.getTime() - STUCK_AFTER_MS) } },
    orderBy: { createdAt: 'asc' },
    take: SWEEP_BATCH,
    select: { id: true },
  });
  if (stuck.length === 0) return 0;
  return enqueueDeliveries(
    deps,
    stuck.map((d) => d.id),
  );
}

/** Runs sweepOnce (and expired-session cleanup) every interval, never overlapping. Returns a stop function. */
export function startSweeper(deps: QueueDeps, intervalMs = SWEEP_INTERVAL_MS): () => void {
  let timer: NodeJS.Timeout;
  const tick = async () => {
    try {
      const n = await sweepOnce(deps);
      if (n > 0) logger.info({ count: n }, 'sweeper re-enqueued stuck deliveries');
      const expired = await deleteExpiredSessions(deps.db);
      if (expired > 0) logger.info({ count: expired }, 'sweeper deleted expired sessions');
    } catch (err) {
      logger.error({ err }, 'sweeper failed');
    }
    timer = setTimeout(tick, intervalMs).unref();
  };
  timer = setTimeout(tick, intervalMs).unref();
  return () => clearTimeout(timer);
}
