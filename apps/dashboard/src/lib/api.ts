/** Thin client for the Hookly API. Calls go to /api/*, which Vite proxies to the API in development. */

// shortcut: the session token lives in localStorage, readable by any script on the page; move it to
// an httpOnly cookie if the dashboard ever loads third-party scripts.
const TOKEN_STORAGE = 'hookly.session';
export const getToken = () => localStorage.getItem(TOKEN_STORAGE);
export const setToken = (token: string) => localStorage.setItem(TOKEN_STORAGE, token);
export const clearToken = () => localStorage.removeItem(TOKEN_STORAGE);

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(
  path: string,
  {
    method = 'GET',
    body,
    key = getToken(),
  }: { method?: string; body?: unknown; key?: string | null } = {},
): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: {
      ...(key && { authorization: `Bearer ${key}` }),
      ...(body !== undefined && { 'content-type': 'application/json' }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  if (res.status === 401 && key && key === getToken()) {
    clearToken(); // session expired or signed out elsewhere: back to the sign-in screen
    window.location.assign('/login');
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    throw new ApiError(res.status, err.message ?? err.error ?? `HTTP ${res.status}`);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export type DeliveryStatus = 'pending' | 'queued' | 'succeeded' | 'failed';

export type Stats = {
  windowHours: number;
  deliveries: number;
  succeeded: number;
  failed: number;
  successRate: number | null;
  avgAttempts: number | null;
  p95LatencyMs: number | null;
  hourly: { hour: string; succeeded: number; failed: number; total: number }[];
};

export type EventSummary = {
  id: string;
  type: string;
  createdAt: string;
  deliveries: { id: string; endpointId: string; status: DeliveryStatus; attemptCount: number }[];
};
export type EventPage = { data: EventSummary[]; nextCursor: string | null };

export type Attempt = {
  id: string;
  attemptNo: number;
  statusCode: number | null;
  durationMs: number;
  error: string | null;
  createdAt: string;
};
export type EventDetail = {
  id: string;
  type: string;
  payload: unknown;
  idempotencyKey: string;
  createdAt: string;
  deliveries: {
    id: string;
    status: DeliveryStatus;
    attemptCount: number;
    deliveredAt: string | null;
    createdAt: string;
    endpoint: { id: string; url: string };
    attempts: Attempt[];
  }[];
};

export type Endpoint = {
  id: string;
  url: string;
  eventTypes: string[];
  status: 'active' | 'disabled';
  createdAt: string;
  updatedAt: string;
};

export type Me = { id: string; name: string; email: string | null; apiKeyPrefix: string };
