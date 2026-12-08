import { Router } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '@hookly/db';
import { generateApiKey } from '@hookly/shared';
import { createSession, hashPassword, verifyPassword } from './auth.js';
import { HttpError, parse } from './http.js';

const email = z.email().trim().toLowerCase();
const signupSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email,
  password: z.string().min(8).max(200),
});
const loginSchema = z.object({ email, password: z.string().min(1).max(200) });

type Db = Pick<PrismaClient, 'app' | 'session'>;

/** Public routes: sign up and sign in. Mounted before the auth middleware. */
// shortcut: no rate limit on login; put one in front (or at the load balancer) before going public.
export function authRouter(db: Db) {
  const router = Router();

  router.post('/signup', async (req, res) => {
    const body = parse(signupSchema, req.body);
    if (await db.app.findUnique({ where: { email: body.email } })) {
      throw new HttpError(409, 'email_taken', 'an account with this email already exists');
    }
    const { key, prefix, hash } = generateApiKey();
    const app = await db.app.create({
      data: {
        name: body.name,
        email: body.email,
        passwordHash: await hashPassword(body.password),
        apiKeyHash: hash,
        apiKeyPrefix: prefix,
      },
    });
    // The API key is returned this once; only its hash is stored.
    res.status(201).json({ token: await createSession(db, app.id), apiKey: key });
  });

  router.post('/login', async (req, res) => {
    const body = parse(loginSchema, req.body);
    const app = await db.app.findUnique({ where: { email: body.email } });
    if (!app?.passwordHash || !(await verifyPassword(body.password, app.passwordHash))) {
      throw new HttpError(401, 'invalid_credentials', 'email or password is wrong');
    }
    res.json({ token: await createSession(db, app.id) });
  });

  return router;
}

/** Signed-in routes under /me. */
export function meRouter(db: Db) {
  const router = Router();

  router.get('/', (_req, res) => {
    const { id, name, email, apiKeyPrefix } = res.locals.app;
    res.json({ id, name, email, apiKeyPrefix });
  });

  router.post('/logout', async (_req, res) => {
    if (res.locals.sessionId) await db.session.delete({ where: { id: res.locals.sessionId } });
    res.status(204).end();
  });

  // Session only: a leaked API key must not be able to lock the owner out by rotating it.
  router.post('/api-key/rotate', async (_req, res) => {
    if (!res.locals.sessionId) {
      throw new HttpError(403, 'session_required', 'sign in to the dashboard to rotate the key');
    }
    const { key, prefix, hash } = generateApiKey();
    await db.app.update({
      where: { id: res.locals.app.id },
      data: { apiKeyHash: hash, apiKeyPrefix: prefix },
    });
    res.json({ apiKey: key, apiKeyPrefix: prefix });
  });

  return router;
}
