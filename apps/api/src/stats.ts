import { Router } from 'express';
import type { PrismaClient } from '@hookly/db';

type Row = {
  total: number;
  succeeded: number;
  failed: number;
  avg_attempts: number | null;
  p95_latency_ms: number | null;
};

/** Delivery stats for the caller's app over the last 24 hours (by delivery creation time). */
export function statsRouter(db: PrismaClient) {
  const router = Router();

  router.get('/', async (_req, res) => {
    const [row] = await db.$queryRaw<Row[]>`
      SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE d.status = 'succeeded')::int AS succeeded,
        count(*) FILTER (WHERE d.status = 'failed')::int AS failed,
        (avg(d.attempt_count) FILTER (WHERE d.attempt_count > 0))::float AS avg_attempts,
        (percentile_cont(0.95) WITHIN GROUP (
          ORDER BY extract(epoch FROM d.delivered_at - d.created_at) * 1000
        ) FILTER (WHERE d.delivered_at IS NOT NULL))::float AS p95_latency_ms
      FROM deliveries d
      JOIN events e ON e.id = d.event_id
      WHERE e.app_id = ${res.locals.app.id}::uuid
        AND d.created_at > now() - interval '24 hours'`;
    if (!row) throw new Error('aggregate query returned no row'); // can't happen: aggregates always return one
    const { total, succeeded, failed, avg_attempts, p95_latency_ms } = row;
    const finished = succeeded + failed;
    res.json({
      windowHours: 24,
      deliveries: total,
      succeeded,
      failed, // failures in the last 24 hours
      successRate: finished ? succeeded / finished : null, // of finished deliveries; in-flight ones excluded
      avgAttempts: avg_attempts,
      p95LatencyMs: p95_latency_ms === null ? null : Math.round(p95_latency_ms),
    });
  });

  return router;
}
