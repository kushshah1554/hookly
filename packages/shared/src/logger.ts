import { pino } from 'pino';

/**
 * JSON lines on stdout, which CloudWatch Logs stores and can query by field.
 * Delivery lines carry eventId, deliveryId and attempt (see the worker's child loggers).
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.VITEST ? 'silent' : 'info'),
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: { level: (label) => ({ level: label }) }, // "error", not 50
});
