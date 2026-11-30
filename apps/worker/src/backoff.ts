/** Seconds to wait before attempt N (index = attempt number; attempt 1 is immediate). */
export const RETRY_SCHEDULE_SECONDS = [0, 0, 30, 120, 600, 1800, 3600, 10_800, 21_600] as const;

const JITTER = 0.2;
const SQS_MAX_VISIBILITY_SECONDS = 12 * 60 * 60;

/**
 * Delay before `nextAttempt`, with ±20% jitter so endpoints that failed together don't retry in lockstep.
 * `scale` shrinks the whole schedule for testing (RETRY_DELAY_SCALE=0.001 runs all 8 attempts in seconds).
 */
export function retryDelaySeconds(nextAttempt: number, scale = 1, random = Math.random): number {
  const index = Math.min(nextAttempt, RETRY_SCHEDULE_SECONDS.length - 1);
  const base = RETRY_SCHEDULE_SECONDS[index] ?? 0;
  const jittered = base * scale * (1 + JITTER * (2 * random() - 1));
  return Math.min(SQS_MAX_VISIBILITY_SECONDS, Math.max(0, Math.round(jittered)));
}
