import { createHmac, timingSafeEqual } from 'node:crypto';

export const SIGNATURE_HEADER = 'Hookly-Signature';
export const EVENT_ID_HEADER = 'Hookly-Event-Id';
export const EVENT_TYPE_HEADER = 'Hookly-Event-Type';

/** Signatures older (or further in the future) than this are rejected, which blocks replays. */
export const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** The body must be the exact bytes sent/received: re-serialised JSON can differ and break the signature. */
type RawBody = string | Buffer;

function hmacHex(secret: string, timestamp: number, rawBody: RawBody): string {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
}

/** Builds the Hookly-Signature value: `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>`. */
export function sign(secret: string, rawBody: RawBody, timestamp = nowSeconds()): string {
  return `t=${timestamp},v1=${hmacHex(secret, timestamp, rawBody)}`;
}

/** All headers the worker sends with a webhook. */
export function webhookHeaders(opts: {
  secret: string;
  rawBody: RawBody;
  eventId: string;
  eventType: string;
  timestamp?: number;
}): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    [SIGNATURE_HEADER]: sign(opts.secret, opts.rawBody, opts.timestamp),
    [EVENT_ID_HEADER]: opts.eventId,
    [EVENT_TYPE_HEADER]: opts.eventType,
  };
}

/**
 * Checks a Hookly-Signature header against the raw body. Accepts several `v1=` values
 * (for secret rotation) and passes if any matches. Never throws on bad input.
 */
export function verify(
  secret: string,
  rawBody: RawBody,
  header: string | undefined,
  { now = nowSeconds(), toleranceSeconds = SIGNATURE_TOLERANCE_SECONDS } = {},
): boolean {
  if (!header) return false;
  let timestamp: number | undefined;
  const signatures: Buffer[] = [];
  for (const part of header.split(',')) {
    const [key, value = ''] = part.trim().split('=', 2);
    if (key === 't' && /^\d+$/.test(value)) timestamp = Number(value);
    if (key === 'v1' && /^[0-9a-f]{64}$/.test(value)) signatures.push(Buffer.from(value, 'hex'));
  }
  if (timestamp === undefined || signatures.length === 0) return false;
  if (Math.abs(now - timestamp) > toleranceSeconds) return false;

  const expected = Buffer.from(hmacHex(secret, timestamp, rawBody), 'hex');
  // Check every candidate (no early exit) so timing doesn't reveal which one matched.
  return signatures.reduce((ok, sig) => timingSafeEqual(sig, expected) || ok, false);
}
