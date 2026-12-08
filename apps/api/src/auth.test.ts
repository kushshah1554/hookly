import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { App } from '@hookly/db';
import { generateApiKey } from '@hookly/shared';
import { createSession, hashPassword, requireApiKey, verifyPassword } from './auth.js';

const good = generateApiKey();
const apps: App[] = [
  {
    id: 'a1',
    name: 'Demo',
    apiKeyHash: good.hash,
    apiKeyPrefix: good.prefix,
    email: null,
    passwordHash: null,
    createdAt: new Date(),
  },
];
type StubSession = { id: string; appId: string; tokenHash: string; expiresAt: Date };
const sessions: StubSession[] = [];
// Stub with the Prisma calls the middleware and createSession make.
const db = {
  app: {
    findMany: async ({ where }: { where: { apiKeyPrefix: string } }) =>
      apps.filter((a) => a.apiKeyPrefix === where.apiKeyPrefix),
  },
  session: {
    create: async ({ data }: { data: Omit<StubSession, 'id'> }) =>
      sessions.push({ id: `s${sessions.length}`, ...data }),
    deleteMany: async ({ where }: { where: { id: string } }) => {
      const i = sessions.findIndex((x) => x.id === where.id);
      if (i >= 0) sessions.splice(i, 1);
    },
    findUnique: async ({ where }: { where: { tokenHash: string } }) => {
      const s = sessions.find((x) => x.tokenHash === where.tokenHash);
      return s && { ...s, app: apps.find((a) => a.id === s.appId) };
    },
  },
} as unknown as Parameters<typeof requireApiKey>[0];

let server: Server;
let base: string;

beforeAll(() => {
  const app = express();
  app.use(requireApiKey(db));
  app.get('/me', (_req, res) => res.json({ id: res.locals.app.id }));
  server = app.listen(0);
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const get = (authorization?: string) =>
  fetch(`${base}/me`, authorization ? { headers: { authorization } } : {});

describe('requireApiKey', () => {
  it('lets a valid key through and exposes the app', async () => {
    const res = await get(`Bearer ${good.key}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 'a1' });
  });

  it.each([
    ['no header', undefined],
    ['wrong scheme', `Basic ${good.key}`],
    ['malformed key', 'Bearer hk_nope'],
    ['unknown key', `Bearer ${generateApiKey().key}`],
    // same prefix, different secret: must fail the hash check, not just the lookup
    ['unknown session', 'Bearer hks_nope'],
    ['matching prefix, wrong key', `Bearer ${good.prefix}${'x'.repeat(46 - good.prefix.length)}`],
  ])('returns 401 for %s', async (_name, header) => {
    const res = await get(header);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    expect(await res.json()).toEqual({ error: 'invalid_api_key' });
  });
});

describe('sessions', () => {
  it('lets a session token through', async () => {
    const token = await createSession(db, 'a1');
    const res = await get(`Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 'a1' });
  });

  it('rejects an expired session and deletes its row', async () => {
    const token = await createSession(db, 'a1');
    const session = sessions.at(-1)!;
    session.expiresAt = new Date(Date.now() - 1000);
    expect((await get(`Bearer ${token}`)).status).toBe(401);
    expect(sessions).not.toContain(session);
  });
});

describe('passwords', () => {
  it('verifies the right password and rejects others', async () => {
    const stored = await hashPassword('correct horse');
    expect(await verifyPassword('correct horse', stored)).toBe(true);
    expect(await verifyPassword('wrong horse', stored)).toBe(false);
    expect(await verifyPassword('correct horse', 'garbage')).toBe(false);
  });
});
