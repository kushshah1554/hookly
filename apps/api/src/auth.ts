import type { RequestHandler } from 'express';
import type { App, PrismaClient } from '@hookly/db';
import { API_KEY_PREFIX_LENGTH, apiKeyMatchesHash, isWellFormedApiKey } from '@hookly/shared';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Locals {
      app: App;
    }
  }
}

type AppLookup = Pick<PrismaClient, 'app'>;

/** Authenticates `Authorization: Bearer hk_...` and puts the caller's app on `res.locals.app`. */
export function requireApiKey(db: AppLookup): RequestHandler {
  return async (req, res, next) => {
    const [scheme, key] = (req.get('authorization') ?? '').split(' ');
    if (scheme?.toLowerCase() === 'bearer' && key && isWellFormedApiKey(key)) {
      // Prefix is not unique, so check the hash of every candidate.
      const candidates = await db.app.findMany({
        where: { apiKeyPrefix: key.slice(0, API_KEY_PREFIX_LENGTH) },
      });
      const app = candidates.find((c) => apiKeyMatchesHash(key, c.apiKeyHash));
      if (app) {
        res.locals.app = app;
        return next();
      }
    }
    res.set('WWW-Authenticate', 'Bearer').status(401).json({ error: 'invalid_api_key' });
  };
}
