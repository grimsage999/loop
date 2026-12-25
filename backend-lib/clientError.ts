// L37: server side of the client error beacon. Re-sanitizes (never trust the
// client), caps the body at 2 KB, rate-limits ~20/min per IP, and logs one
// `client-error` line that the Health Check log scan picks up.
import type { Context } from 'hono';
import { CLIENT_ERROR_MAX_BODY_BYTES, sanitizeClientError } from '../src/lib/errorBeacon';

export const CLIENT_ERROR_RATE_LIMIT = 20;
export const CLIENT_ERROR_WINDOW_MS = 60_000;

type Options = {
  log?: (...args: unknown[]) => void;
  now?: () => number;
};

function clientIp(c: Context): string {
  const fwd = c.req.header('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  return c.req.header('x-real-ip') || 'unknown';
}

export function createClientErrorHandler(opts: Options = {}) {
  const log = opts.log ?? ((...a: unknown[]) => console.error(...a));
  const now = opts.now ?? Date.now;
  const hits = new Map<string, number[]>();

  return async (c: Context) => {
    const t = now();
    const ip = clientIp(c);
    const recent = (hits.get(ip) ?? []).filter((ts) => t - ts < CLIENT_ERROR_WINDOW_MS);
    if (recent.length >= CLIENT_ERROR_RATE_LIMIT) {
      hits.set(ip, recent);
      return c.body(null, 429);
    }
    recent.push(t);
    hits.set(ip, recent);
    if (hits.size > 5000) {
      for (const [k, v] of hits) if (!v.some((ts) => t - ts < CLIENT_ERROR_WINDOW_MS)) hits.delete(k);
    }

    const declared = Number(c.req.header('content-length') || 0);
    if (declared > CLIENT_ERROR_MAX_BODY_BYTES) return c.body(null, 413);
    const text = await c.req.text();
    if (new TextEncoder().encode(text).length > CLIENT_ERROR_MAX_BODY_BYTES) return c.body(null, 413);

    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return c.body(null, 400);
    }
    log('client-error', JSON.stringify(sanitizeClientError(raw)));
    return c.body(null, 204);
  };
}
