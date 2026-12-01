import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { webhookHeaders } from '@hookly/shared';
import { configFromEnv, createReceiver, type ReceiverConfig } from './receiver.js';

let server: Server | undefined;
afterEach(() => server?.close());

function start(overrides: Partial<ReceiverConfig> = {}) {
  const receiver = createReceiver({
    secrets: ['whsec_a'],
    failRate: 0,
    slowRate: 0,
    maxDelayMs: 0,
    ...overrides,
  });
  server = receiver.app.listen(0);
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const send = (eventId: string, secret = 'whsec_a', path = '/hooks') => {
    const rawBody = JSON.stringify({ id: eventId });
    return fetch(`${base}${path}`, {
      method: 'POST',
      headers: webhookHeaders({ secret, rawBody, eventId, eventType: 'test' }),
      body: rawBody,
    });
  };
  const stats = async () => (await fetch(`${base}/stats`)).json();
  return { send, stats };
}

describe('mock receiver', () => {
  it('accepts valid signatures from any configured secret and counts duplicates', async () => {
    const { send, stats } = start({ secrets: ['whsec_a', 'whsec_b'] });
    expect((await send('e1')).status).toBe(200);
    expect((await send('e2', 'whsec_b')).status).toBe(200);
    expect((await send('e1')).status).toBe(200);
    expect(await stats()).toEqual({
      received: 3,
      invalidSignature: 0,
      injectedFailures: 0,
      accepted: 3,
      duplicate: 1,
    });
  });

  it('answers POST /status/<code> with that code', async () => {
    const { send, stats } = start({ failRate: 1 });
    expect((await send('e1', 'whsec_a', '/status/410')).status).toBe(410);
    expect((await send('e1', 'whsec_wrong', '/status/410')).status).toBe(401);
    expect(await stats()).toMatchObject({ received: 2, invalidSignature: 1, injectedFailures: 0 });
  });

  it('rejects a bad signature with 401', async () => {
    const { send, stats } = start();
    expect((await send('e1', 'whsec_wrong')).status).toBe(401);
    expect(await stats()).toMatchObject({ received: 1, invalidSignature: 1, accepted: 0 });
  });

  it('injects failures, and a retry after a failure is not a duplicate', async () => {
    // Two rolls per request (slow, then fail): the first request fails, the retry succeeds.
    const rolls = [1, 0.1, 1, 0.9];
    const { send, stats } = start({ failRate: 0.5, random: () => rolls.shift() ?? 1 });
    expect((await send('e1')).status).toBe(500);
    expect((await send('e1')).status).toBe(200);
    expect(await stats()).toMatchObject({
      received: 2,
      injectedFailures: 1,
      accepted: 1,
      duplicate: 0,
    });
  });

  it('delays slow responses up to maxDelayMs', async () => {
    const { send } = start({ slowRate: 1, maxDelayMs: 200, random: () => 0.999 });
    const started = Date.now();
    await send('e1');
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
  });

  it('reads config from env and rejects bad values', () => {
    expect(configFromEnv({ WEBHOOK_SECRETS: 'whsec_a, whsec_b', FAIL_RATE: '0.3' })).toEqual({
      secrets: ['whsec_a', 'whsec_b'],
      failRate: 0.3,
      slowRate: 0,
      maxDelayMs: 15000,
    });
    expect(() => configFromEnv({})).toThrow(/WEBHOOK_SECRETS/);
    expect(() => configFromEnv({ WEBHOOK_SECRETS: 'x', FAIL_RATE: '1.5' })).toThrow(/FAIL_RATE/);
    expect(() => configFromEnv({ WEBHOOK_SECRETS: 'x', SLOW_RATE: 'abc' })).toThrow(/SLOW_RATE/);
  });
});
