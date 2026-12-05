import type { ErrorRequestHandler } from 'express';
import type { z } from 'zod';
import { logger } from '@hookly/shared';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export function parse<T extends z.ZodType>(
  schema: T,
  input: unknown,
  what = 'request body',
): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const issues = result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    throw new HttpError(400, 'invalid_request', `${what} is invalid`, issues);
  }
  return result.data;
}

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.code, message: err.message, details: err.details });
    return;
  }
  // body-parser errors (bad JSON, too large) carry a 4xx status.
  const status = typeof err?.status === 'number' && err.status < 500 ? err.status : 500;
  if (status === 500) logger.error({ err, method: req.method, path: req.path }, 'unhandled error');
  res.status(status).json({ error: status === 500 ? 'internal_error' : 'bad_request' });
};
