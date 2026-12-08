import express from 'express';
import { logger, type UrlPolicy } from '@hookly/shared';
import { authRouter, meRouter } from './accounts.js';
import { requireApiKey } from './auth.js';
import { deliveriesRouter } from './deliveries.js';
import { endpointsRouter } from './endpoints.js';
import { eventsRouter, type EventsDeps } from './events.js';
import { errorHandler } from './http.js';
import { statsRouter } from './stats.js';

export type AppDeps = EventsDeps & { urlPolicy: UrlPolicy };

export function createApp(deps: AppDeps) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());

  // Load balancer checks, before auth. Live: the process answers. Ready: it can reach the database.
  app.get('/healthz', (_req, res) => {
    res.json({ status: 'ok' });
  });

  
  app.get('/readyz', async (_req, res) => {
    try {
      await deps.db.$queryRaw`SELECT 1`;
      res.json({ status: 'ready' });
    } catch (err) {
      logger.error({ err }, 'readiness check failed');
      res.status(503).json({ status: 'unavailable' });
    }
  });

  app.use('/auth', authRouter(deps.db));
  app.use(requireApiKey(deps.db));

  app.use('/me', meRouter(deps.db));
  app.use('/endpoints', endpointsRouter(deps, deps.urlPolicy));
  app.use('/events', eventsRouter(deps));
  app.use('/deliveries', deliveriesRouter(deps));
  app.use('/stats', statsRouter(deps.db));

  app.use(errorHandler);
  return app;
}
