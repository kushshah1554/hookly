import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { RequestHandler } from 'express';
import type { App, PrismaClient } from '@hookly/db';
import {
  API_KEY_PREFIX_LENGTH,
  apiKeyMatchesHash,
  hashApiKey,
  isWellFormedApiKey,
} from '@hookly/shared';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Locals {
      app: App;
      /** Set when the caller signed in to the dashboard rather than using an API key. */
      sessionId?: string | undefined;
    }
  }
}

type AppLookup = Pick<PrismaClient, 'app' | 'session'>;

const SESSION_PREFIX = 'hks_';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

/** `salt:hash`, both hex. scrypt is in node:crypto, so no bcrypt dependency. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scryptAsync(password, salt, 64)).toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const expected = Buffer.from(hash, 'hex');
  const actual = await scryptAsync(password, Buffer.from(salt, 'hex'), expected.length);
  return timingSafeEqual(actual, expected);
}

/** Creates a session and returns its token (only its hash is stored). */
export async function createSession(db: Pick<PrismaClient, 'session'>, appId: string) {
  const token = `${SESSION_PREFIX}${randomBytes(32).toString('base64url')}`;
  await db.session.create({
    data: { appId, tokenHash: hashApiKey(token), expiresAt: new Date(Date.now() + SESSION_TTL_MS) },
  });
  return token;
}

/** Removes expired sessions nobody presented again; the API sweeper calls this. */
export async function deleteExpiredSessions(db: Pick<PrismaClient, 'session'>, now = new Date()) {
  return (await db.session.deleteMany({ where: { expiresAt: { lte: now } } })).count;
}

async function appForToken(db: AppLookup, token: string) {
  if (token.startsWith(SESSION_PREFIX)) {
    const session = await db.session.findUnique({
      where: { tokenHash: hashApiKey(token) },
      include: { app: true },
    });
    if (!session) return null;
    if (session.expiresAt <= new Date()) {
      // deleteMany: no error if the sweeper or a parallel request already removed it.
      await db.session.deleteMany({ where: { id: session.id } });
      return null;
    }
    return { app: session.app, sessionId: session.id };
  }
  if (!isWellFormedApiKey(token)) return null;
  // Prefix is not unique, so check the hash of every candidate.
  const candidates = await db.app.findMany({
    where: { apiKeyPrefix: token.slice(0, API_KEY_PREFIX_LENGTH) },
  });
  const app = candidates.find((c) => apiKeyMatchesHash(token, c.apiKeyHash));
  return app ? { app } : null;
}

/**
 * Authenticates `Authorization: Bearer hk_...` (API key) or `Bearer hks_...` (dashboard session)
 * and puts the caller's app on `res.locals.app`.
 */
export function requireApiKey(db: AppLookup): RequestHandler {
  return async (req, res, next) => {
    const [scheme, token] = (req.get('authorization') ?? '').split(' ');
    const found = scheme?.toLowerCase() === 'bearer' && token && (await appForToken(db, token));
    if (found) {
      res.locals.app = found.app;
      res.locals.sessionId = found.sessionId;
      return next();
    }
    res.set('WWW-Authenticate', 'Bearer').status(401).json({ error: 'invalid_api_key' });
  };
}
