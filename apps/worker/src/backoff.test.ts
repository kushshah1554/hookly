import { describe, expect, it } from 'vitest';
import { retryDelaySeconds } from './backoff.js';

const noJitter = () => 0.5;

describe('retryDelaySeconds', () => {
  it('follows the schedule: 30s, 2m, 10m, 30m, 1h, 3h, 6h', () => {
    expect([2, 3, 4, 5, 6, 7, 8].map((n) => retryDelaySeconds(n, 1, noJitter))).toEqual([
      30, 120, 600, 1800, 3600, 10_800, 21_600,
    ]);
  });

  it('applies at most ±20% jitter', () => {
    expect(retryDelaySeconds(4, 1, () => 0)).toBe(480);
    expect(retryDelaySeconds(4, 1, () => 1)).toBe(720);
    for (let i = 0; i < 100; i++) {
      const d = retryDelaySeconds(4);
      expect(d).toBeGreaterThanOrEqual(480);
      expect(d).toBeLessThanOrEqual(720);
    }
  });

  it('scales the schedule down for testing', () => {
    expect(retryDelaySeconds(8, 1 / 60, noJitter)).toBe(360); // 6h -> 6min
    expect(retryDelaySeconds(2, 0.001, noJitter)).toBe(0);
  });

  it('never exceeds the 12h SQS visibility limit, even past the schedule', () => {
    expect(retryDelaySeconds(20, 10, () => 1)).toBe(12 * 60 * 60);
  });
});
