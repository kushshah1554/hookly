import express from 'express';
import type { PrismaClient } from '@hookly/db';
import { requireApiKey } from './auth.js';
import { endpointsRouter } from './endpoints.js';
import { errorHandler } from './http.js';

export function createApp(
  db: PrismaClient,
  opts = { allowHttp: process.env.NODE_ENV !== 'production' },
) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());

  app.use(requireApiKey(db));

  app.get('/me', (_req, res) => {
    const { id, name } = res.locals.app;
    res.json({ id, name });
  });
  app.use('/endpoints', endpointsRouter(db, opts));

  app.use(errorHandler);
  return app;
}
