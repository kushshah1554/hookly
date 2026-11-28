import express from 'express';
import { requireApiKey } from './auth.js';
import { endpointsRouter } from './endpoints.js';
import { eventsRouter, type EventsDeps } from './events.js';
import { errorHandler } from './http.js';

export type AppDeps = EventsDeps & { allowHttp: boolean };

export function createApp(deps: AppDeps) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());

  app.use(requireApiKey(deps.db));

  app.get('/me', (_req, res) => {
    const { id, name } = res.locals.app;
    res.json({ id, name });
  });
  app.use('/endpoints', endpointsRouter(deps.db, deps));
  app.use('/events', eventsRouter(deps));

  app.use(errorHandler);
  return app;
}
