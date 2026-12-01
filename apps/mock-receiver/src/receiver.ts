import express from 'express';
import { EVENT_ID_HEADER, SIGNATURE_HEADER, verify } from '@hookly/shared';

export interface ReceiverConfig {
  /** Endpoint signing secrets to accept (several, so one receiver can serve several endpoints). */
  secrets: string[];
  /** Share of valid requests answered with a 500 (0–1). */
  failRate: number;
  /** Share of requests delayed by a random 0..maxDelayMs before answering (0–1). */
  slowRate: number;
  maxDelayMs: number;
  random?: () => number;
}

export interface Stats {
  received: number;
  invalidSignature: number;
  injectedFailures: number;
  accepted: number;
  /** Accepted requests for an event ID that was already accepted: a real duplicate delivery. */
  duplicate: number;
}

export function createReceiver({
  secrets,
  failRate,
  slowRate,
  maxDelayMs,
  random = Math.random,
}: ReceiverConfig) {
  const stats: Stats = {
    received: 0,
    invalidSignature: 0,
    injectedFailures: 0,
    accepted: 0,
    duplicate: 0,
  };
  const acceptedIds = new Set<string>();
  const app = express();

  app.get('/stats', (_req, res) => res.json(stats));

  // Raw bytes: the signature covers the body exactly as sent.
  app.post('/{*path}', express.raw({ type: () => true, limit: '1mb' }), async (req, res) => {
    stats.received++;
    const body: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const header = req.get(SIGNATURE_HEADER);
    if (!secrets.some((secret) => verify(secret, body, header))) {
      stats.invalidSignature++;
      res.status(401).json({ error: 'invalid signature' });
      return;
    }
    // POST /status/410 always answers 410: lets one receiver play a dead or broken endpoint.
    const forced = /^\/status\/([1-5]\d\d)$/.exec(req.path)?.[1];
    if (forced) {
      res.status(Number(forced)).json({ forced: true });
      return;
    }
    if (random() < slowRate) await new Promise((r) => setTimeout(r, random() * maxDelayMs));
    if (random() < failRate) {
      stats.injectedFailures++;
      res.status(500).json({ error: 'injected failure' });
      return;
    }
    stats.accepted++;
    const eventId = req.get(EVENT_ID_HEADER) ?? '';
    if (acceptedIds.has(eventId)) stats.duplicate++;
    acceptedIds.add(eventId);
    res.json({ ok: true });
  });

  return { app, stats };
}

function rate(name: string, env: NodeJS.ProcessEnv): number {
  const value = Number(env[name] ?? 0);
  if (!(value >= 0 && value <= 1)) throw new Error(`${name} must be between 0 and 1`);
  return value;
}

export function configFromEnv(env = process.env): ReceiverConfig {
  const secrets = (env.WEBHOOK_SECRETS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (secrets.length === 0)
    throw new Error('WEBHOOK_SECRETS is not set (comma-separated whsec_ values)');
  const maxDelayMs = Number(env.MAX_DELAY_MS ?? 15000);
  if (!(maxDelayMs >= 0)) throw new Error('MAX_DELAY_MS must be a non-negative number');
  return {
    secrets,
    failRate: rate('FAIL_RATE', env),
    slowRate: rate('SLOW_RATE', env),
    maxDelayMs,
  };
}
