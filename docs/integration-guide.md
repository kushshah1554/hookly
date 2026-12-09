# Hookly integration guide

This guide covers both sides of a webhook with Hookly:

- **Sender side.** Your application publishes events to Hookly.
- **Receiver side.** Your server receives those events and checks that each one really came from Hookly.

```
┌──────────────┐  POST /events   ┌──────────┐  POST (signed)   ┌──────────────┐
│ Your sender  │ ──────────────▶ │  Hookly  │ ───────────────▶ │ Your receiver│
│ (API key)    │ ◀── 202 {id} ── │          │ ◀─── 2xx ─────── │ (secret)     │
└──────────────┘                 └──────────┘                  └──────────────┘
```

Hookly takes care of delivery: queueing, retries with backoff, timeouts, and a record of every attempt. Your sender publishes once and moves on.

---

## 1. Before you start

| You need                       | Where to get it                                                                                 | Used by  |
| ------------------------------ | ----------------------------------------------------------------------------------------------- | -------- |
| **API key** (`hk_…`)           | Dashboard → **API key** tab. Shown once at sign-up or after **Rotate API key**.                 | Sender   |
| **Endpoint**                   | Dashboard → **Endpoints** → **Add endpoint**: your receiver's URL and the event types it wants. | Hookly   |
| **Signing secret** (`whsec_…`) | Shown once when you create the endpoint, or after **Rotate secret**.                            | Receiver |

Keep both credentials on your servers. Never put them in browser code, mobile apps, or source control.

---

## 2. Sender side: publishing an event

### The request

```http
POST /events
Authorization: Bearer hk_your_api_key
Idempotency-Key: order-1001-created
Content-Type: application/json

{
  "type": "order.created",
  "payload": { "orderId": "ord_1001", "total": 49.99, "currency": "USD" }
}
```

| Part              | Required | Rules                                                                                              |
| ----------------- | -------- | -------------------------------------------------------------------------------------------------- |
| `Authorization`   | Yes      | `Bearer` followed by your API key.                                                                 |
| `Idempotency-Key` | Yes      | Any unique string, up to 255 characters. See [Idempotency](#idempotency).                          |
| `type`            | Yes      | Up to 100 characters: letters, digits, `.`, `_`, `-`. Use a `noun.verb` name such as `order.paid`. |
| `payload`         | Yes      | A JSON **object** (not an array or a single value), up to about 100 KB.                            |

### The response

```http
HTTP/1.1 202 Accepted

{ "id": "e6057bae-aa8b-44cf-9a60-654409dd7a80" }
```

`202` means Hookly has stored the event and will deliver it. It does **not** mean your receiver already got it. Delivery happens in the background, and you can follow it in the dashboard under **Events**.

Hookly creates one delivery for every **active** endpoint subscribed to the event's `type`. If no endpoint subscribes, the event is stored with no deliveries.

### Idempotency

Networks fail. If your request times out, you can't tell whether Hookly received it, so you send it again. The `Idempotency-Key` makes that safe:

- **Same key again:** Hookly returns the **original** event id and sends nothing new.
- **New key:** Hookly creates a new event.

Build the key from the business action, for example `order-1001-created`, rather than generating a random one on each try. That way a retry carries the same key.

### Errors

| Status                | `error`                   | Meaning                                          | What to do                                 |
| --------------------- | ------------------------- | ------------------------------------------------ | ------------------------------------------ |
| `400`                 | `missing_idempotency_key` | No `Idempotency-Key` header.                     | Add the header.                            |
| `400`                 | `invalid_request`         | The body is invalid. `details` lists the fields. | Fix the request. Don't retry it unchanged. |
| `401`                 | `invalid_api_key`         | Missing, wrong, or rotated key.                  | Check the key in the dashboard.            |
| `5xx` / network error | —                         | Hookly could not process the request.            | Retry with the **same** idempotency key.   |

### Example (Node.js)

```js
const res = await fetch(`${HOOKLY_URL}/events`, {
  method: 'POST',
  headers: {
    authorization: `Bearer ${process.env.HOOKLY_API_KEY}`,
    'idempotency-key': `order-${order.id}-created`,
    'content-type': 'application/json',
  },
  body: JSON.stringify({
    type: 'order.created',
    payload: { orderId: order.id, total: order.total },
  }),
});
if (!res.ok) throw new Error(`Hookly rejected the event: ${res.status} ${await res.text()}`);
const { id } = await res.json(); // keep it to look the event up in the dashboard
```

### Example (curl)

```bash
curl -X POST "$HOOKLY_URL/events" \
  -H "Authorization: Bearer $HOOKLY_API_KEY" \
  -H "Idempotency-Key: order-1001-created" \
  -H "Content-Type: application/json" \
  -d '{"type":"order.created","payload":{"orderId":"ord_1001"}}'
```

---

## 3. Receiver side: accepting deliveries

### What Hookly sends

Hookly makes a `POST` to your endpoint URL:

```http
POST /webhooks
Content-Type: application/json
Hookly-Event-Id: e6057bae-aa8b-44cf-9a60-654409dd7a80
Hookly-Event-Type: order.created
Hookly-Signature: t=1796761835,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd

{
  "id": "e6057bae-aa8b-44cf-9a60-654409dd7a80",
  "type": "order.created",
  "createdAt": "2026-12-08T20:30:25.863Z",
  "data": { "orderId": "ord_1001", "total": 49.99, "currency": "USD" }
}
```

| Field                        | Meaning                                                                                       |
| ---------------------------- | --------------------------------------------------------------------------------------------- |
| `id` / `Hookly-Event-Id`     | The event's unique id. The same on every retry. Use it to spot duplicates.                    |
| `type` / `Hookly-Event-Type` | The event type the sender published.                                                          |
| `createdAt`                  | When Hookly accepted the event.                                                               |
| `data`                       | The sender's `payload`, unchanged.                                                            |
| `Hookly-Signature`           | Proof the request came from Hookly. See [section 4](#4-receiver-side-checking-the-signature). |

### How to respond

Hookly only looks at the **status code**. It ignores the response body.

| You return                                                                           | Hookly does                                                                                             |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| **2xx** within 10 seconds                                                            | Marks the delivery **succeeded**.                                                                       |
| **410 Gone**                                                                         | Marks the delivery **failed** and **disables the endpoint**. No more deliveries until you re-enable it. |
| Any other status, a redirect (3xx), no answer within **10 s**, or a connection error | Counts as a failed attempt and **retries later**.                                                       |

### Retries

A failed delivery is retried up to **8 attempts in total**. The waits between attempts grow, each varied by ±20% so receivers aren't hit all at once:

| Before attempt | 1   | 2   | 3    | 4     | 5      | 6      | 7   | 8   |
| -------------- | --- | --- | ---- | ----- | ------ | ------ | --- | --- |
| Wait           | now | now | 30 s | 2 min | 10 min | 30 min | 1 h | 3 h |

After the 8th failure the delivery is marked **failed** and appears under **Failed deliveries**. Once your receiver is fixed, you can replay it from there, or replay every failed delivery of an endpoint from **Endpoints → Replay failed**.

### Rules for a reliable receiver

1. **Check the signature first.** If it's invalid, return `401` and do nothing else.
2. **Respond fast.** Save the event, return `200`, and do slow work (emails, other APIs) afterwards in a background job. Anything over 10 seconds counts as a failure, and the event is sent again.
3. **Expect duplicates.** Delivery is _at least once_: a timeout or a lost response means Hookly sends the event again. Store each `id` you have processed and skip ones you have already seen.
4. **Don't rely on order.** Retries mean `order.paid` can arrive before `order.created`. Use `createdAt` or your own data to decide what's current.
5. **Return 410 only on purpose.** It switches the endpoint off.

---

## 4. Receiver side: checking the signature

Anyone can send a `POST` to your URL. The signature proves that a request came from Hookly and that nobody changed it on the way.

### The header

```
Hookly-Signature: t=1796761835,v1=5257a869e7ec…
```

- `t`: when Hookly signed the request, in Unix seconds.
- `v1`: an HMAC-SHA256, in hex, made with your endpoint's signing secret.

### The check, step by step

1. **Read the raw body.** Use the exact bytes you received, **before** any JSON parsing. Parsing and re-serialising can change spacing or key order, and then the signature won't match.
2. **Split the header** on `,` to get `t` and `v1`.
3. **Reject old requests.** If `t` is more than **5 minutes** away from your clock, reject it. This stops someone from recording a real request and sending it again later.
4. **Compute the expected signature:**
   ```
   expected = hex( HMAC_SHA256( key = your_secret, message = t + "." + raw_body ) )
   ```
5. **Compare** `expected` with `v1` using a **constant-time** comparison (`crypto.timingSafeEqual` in Node.js, `hmac.compare_digest` in Python). A normal `==` can leak, through timing, how much of the signature was right.
6. **On a match**, process the event and return `200`. **Otherwise**, return `401`.

### Example (Node.js + Express)

```js
import { createHmac, timingSafeEqual } from 'node:crypto';
import express from 'express';

const SECRET = process.env.HOOKLY_WEBHOOK_SECRET; // whsec_...
const TOLERANCE_SECONDS = 5 * 60;

function verifyHooklySignature(rawBody, header) {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(',').map((p) => p.trim().split('=', 2)));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !/^[0-9a-f]{64}$/.test(parts.v1 ?? '')) return false;
  if (Math.abs(Date.now() / 1000 - t) > TOLERANCE_SECONDS) return false;

  const expected = createHmac('sha256', SECRET).update(`${t}.`).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(parts.v1, 'hex'));
}

const app = express();

// express.raw keeps the body as the exact bytes Hookly signed.
app.post('/webhooks', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!verifyHooklySignature(req.body, req.get('hookly-signature'))) {
    return res.status(401).send('invalid signature');
  }
  const event = JSON.parse(req.body.toString('utf8'));

  if (await alreadyProcessed(event.id)) return res.sendStatus(200); // duplicate: acknowledge, skip
  await saveForProcessing(event); // quick write; heavy work happens in a background job
  res.sendStatus(200);
});
```

### Example (Python + Flask)

```python
import hashlib, hmac, os, time
from flask import Flask, request, abort

SECRET = os.environ["HOOKLY_WEBHOOK_SECRET"].encode()
TOLERANCE_SECONDS = 5 * 60
app = Flask(__name__)

def verify_hookly_signature(raw_body: bytes, header: str | None) -> bool:
    if not header:
        return False
    parts = dict(p.strip().split("=", 1) for p in header.split(",") if "=" in p)
    try:
        t = int(parts["t"])
        received = parts["v1"]
    except (KeyError, ValueError):
        return False
    if abs(time.time() - t) > TOLERANCE_SECONDS:
        return False
    expected = hmac.new(SECRET, f"{t}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, received)

@app.post("/webhooks")
def webhooks():
    if not verify_hookly_signature(request.get_data(), request.headers.get("Hookly-Signature")):
        abort(401)
    event = request.get_json()
    # skip if event["id"] was already processed; otherwise store it, then return quickly
    return "", 200
```

### Common mistakes

| Symptom                        | Cause                                                                                                          |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Every signature fails          | You verified the **parsed** JSON instead of the raw body, or you're using the wrong endpoint's secret.         |
| Signatures fail after a while  | Your server's clock is off by more than 5 minutes. Turn on NTP time sync.                                      |
| Failing right after a rotation | The receiver still has the old secret. Update it and restart. Deliveries rejected in the meantime are retried. |

### Rotating the signing secret

Dashboard → **Endpoints** → **Rotate secret**. The old secret stops working immediately. Put the new one on your receiver as soon as you can. Deliveries rejected with `401` in between are retried, so none are lost.

---

## 5. Testing locally

This repository includes two small apps that play both roles:

| App           | What it does                                                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `senderApp`   | A web form that publishes events through a backend holding the API key.                                                                                |
| `receiverApp` | An endpoint that checks signatures and shows each delivery live. It can answer 200, 500, 410, or slowly (12 s), so you can watch retries and failures. |

See the README in each folder for setup. When Hookly runs in Docker and your receiver runs on your machine, use the endpoint URL `http://host.docker.internal:<port>/webhooks`.

---

## 6. Quick reference

**Sender**

- `POST /events` with `Authorization: Bearer hk_…` and `Idempotency-Key`.
- Body: `{ "type": "...", "payload": { ... } }`.
- `202 { id }` means accepted. Retry errors with the **same** idempotency key.

**Receiver**

- Check `Hookly-Signature` against the **raw body**: `HMAC_SHA256(secret, t + "." + body)`, within 5 minutes, compared in constant time.
- Return `2xx` within 10 s. `410` disables the endpoint. Anything else is retried, up to 8 attempts.
- Deduplicate on the event `id`. Don't rely on order.
