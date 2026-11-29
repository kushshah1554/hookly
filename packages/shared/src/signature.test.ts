import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { generateEndpointSecret } from './apiKey.js';
import { sign, verify, webhookHeaders } from './signature.js';

const secret = generateEndpointSecret();
const body = JSON.stringify({ id: 'evt_1', type: 'order.created', data: { total: 19.99 } });
const now = 1_800_000_000;

describe('sign', () => {
  it('builds t=<timestamp>,v1=<hex HMAC-SHA256 of "<t>.<body>">', () => {
    const expected = createHmac('sha256', secret).update(`${now}.${body}`).digest('hex');
    expect(sign(secret, body, now)).toBe(`t=${now},v1=${expected}`);
  });

  it('treats a string and its UTF-8 bytes the same', () => {
    const unicode = '{"name":"नमस्ते"}';
    expect(sign(secret, Buffer.from(unicode), now)).toBe(sign(secret, unicode, now));
  });
});

describe('webhookHeaders', () => {
  it('includes the signature, event id, and event type', () => {
    const headers = webhookHeaders({
      secret,
      rawBody: body,
      eventId: 'evt_1',
      eventType: 'order.created',
      timestamp: now,
    });
    expect(headers).toEqual({
      'Content-Type': 'application/json',
      'Hookly-Signature': sign(secret, body, now),
      'Hookly-Event-Id': 'evt_1',
      'Hookly-Event-Type': 'order.created',
    });
  });
});

describe('verify', () => {
  const header = sign(secret, body, now);

  it('accepts a valid signature', () => {
    expect(verify(secret, body, header, { now })).toBe(true);
    expect(verify(secret, Buffer.from(body), header, { now })).toBe(true);
  });

  it('rejects a changed body', () => {
    expect(verify(secret, body.replace('19.99', '0.01'), header, { now })).toBe(false);
    expect(verify(secret, `${body} `, header, { now })).toBe(false);
  });

  it('rejects the wrong secret', () => {
    expect(verify(generateEndpointSecret(), body, header, { now })).toBe(false);
  });

  it('rejects a timestamp older than 5 minutes, and accepts one just inside', () => {
    expect(verify(secret, body, header, { now: now + 301 })).toBe(false);
    expect(verify(secret, body, header, { now: now + 300 })).toBe(true);
  });

  it('rejects a timestamp more than 5 minutes in the future', () => {
    expect(verify(secret, body, header, { now: now - 301 })).toBe(false);
  });

  it('rejects a re-timestamped signature (attacker bumps t to dodge the age check)', () => {
    const forged = header.replace(`t=${now}`, `t=${now + 1000}`);
    expect(verify(secret, body, forged, { now: now + 1000 })).toBe(false);
  });

  it('passes if any of several v1 signatures matches (secret rotation)', () => {
    const old = sign(generateEndpointSecret(), body, now).split(',')[1];
    expect(verify(secret, body, `${header},${old}`, { now })).toBe(true);
    expect(verify(secret, body, `t=${now},${old}`, { now })).toBe(false);
  });

  it.each([
    undefined,
    '',
    'garbage',
    `t=${now}`,
    `v1=${'a'.repeat(64)}`,
    `t=abc,v1=${'a'.repeat(64)}`,
    `t=${now},v1=nothex`,
    `t=${now},v1=${'a'.repeat(63)}`,
  ])('rejects malformed header %j without throwing', (bad) => {
    expect(verify(secret, body, bad, { now })).toBe(false);
  });
});
