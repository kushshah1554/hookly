import express from 'express';
import type { PrismaClient } from '@hookly/db';
import { requireApiKey } from './auth.js';

export function createApp(db: PrismaClient) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());

  app.use(requireApiKey(db));

  app.get('/me', (_req, res) => {
    const { id, name } = res.locals.app;
    res.json({ id, name });
  });

  return app;
}
