// L37: client error beacon. Crashes on crew phones are invisible to the
// server; this reports a sanitized summary to /api/client-error so the
// Health Check log scan sees them. No PII: no uid, email, task or store
// text, no query strings (invite tokens live there).

export type ClientErrorReport = {
  msg: string;
  stack: string;
  route: string;
  appVersion: string;
};

export const CLIENT_ERROR_MAX_BODY_BYTES = 2048;
export const CLIENT_ERROR_MSG_MAX = 300;
export const CLIENT_ERROR_STACK_LINES = 3;
export const CLIENT_ERROR_STACK_LINE_MAX = 200;
const MAX_REPORTS_PER_PAGE = 10;

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const URL_QUERY_RE = /(https?:\/\/[^\s?#"')]+)[?#][^\s"')]*/g;
const QUOTED_RE = /(["'`])(?:(?!\1).){1,200}\1/g;
// Opaque IDs (uids, store IDs, invite tokens): 16+ chars with a digit, or
// 24+ mixed-case chars. Plain words like "permission-denied" are kept.
const LONG_ID_RE = /[A-Za-z0-9_-]{16,}/g;

function looksLikeId(tok: string): boolean {
  if (/\d/.test(tok)) return true;
  return tok.length >= 24 && /[a-z]/.test(tok) && /[A-Z]/.test(tok);
}

export function redactText(input: unknown): string {
  return String(input ?? '')
    .replace(EMAIL_RE, '[email]')
    .replace(URL_QUERY_RE, '$1')
    .replace(QUOTED_RE, '$1…$1')
    .replace(LONG_ID_RE, (tok) => (looksLikeId(tok) ? '[id]' : tok));
}

function clip(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) : s;
}

export function sanitizeClientError(raw: unknown): ClientErrorReport {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const stack = String(r.stack ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, CLIENT_ERROR_STACK_LINES)
    .map((l) => clip(redactText(l), CLIENT_ERROR_STACK_LINE_MAX))
    .join('\n');
  const route = String(r.route ?? '').split(/[?#]/)[0];
  return {
    msg: clip(redactText(r.msg), CLIENT_ERROR_MSG_MAX),
    stack,
    route: clip(redactText(route), 100),
    appVersion: clip(String(r.appVersion ?? '').replace(/[^A-Za-z0-9._-]/g, ''), 40),
  };
}

function isPermissionDenied(v: unknown): v is { code: string; message?: string; stack?: string } {
  return !!v && typeof v === 'object' && (v as any).code === 'permission-denied';
}

declare const __LOOP_APP_VERSION__: string | undefined;
export const APP_VERSION: string =
  typeof __LOOP_APP_VERSION__ !== 'undefined' && __LOOP_APP_VERSION__ ? __LOOP_APP_VERSION__ : 'dev';

type BeaconTarget = {
  addEventListener: (type: string, fn: (ev: any) => void) => void;
  location?: { pathname?: string };
};

export type InstallOptions = {
  target?: BeaconTarget;
  consoleObj?: { error: (...args: any[]) => void };
  send?: (report: ClientErrorReport) => void;
  appVersion?: string;
};

function defaultSend(report: ClientErrorReport) {
  try {
    const body = JSON.stringify(report);
    if (body.length > CLIENT_ERROR_MAX_BODY_BYTES) return;
    void fetch('/api/client-error', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Never let reporting throw.
  }
}

export function installErrorBeacon(opts: InstallOptions = {}): () => void {
  const target = opts.target ?? (typeof window !== 'undefined' ? (window as unknown as BeaconTarget) : undefined);
  const consoleObj = opts.consoleObj ?? console;
  const send = opts.send ?? defaultSend;
  const appVersion = opts.appVersion ?? APP_VERSION;
  if (!target) return () => {};

  let sent = 0;
  const seen = new Set<string>();
  const report = (msg: unknown, stack: unknown) => {
    if (sent >= MAX_REPORTS_PER_PAGE) return;
    const clean = sanitizeClientError({ msg, stack, route: target.location?.pathname ?? '', appVersion });
    const key = clean.msg + '|' + clean.stack.split('\n')[0];
    if (seen.has(key)) return;
    seen.add(key);
    sent += 1;
    try {
      send(clean);
    } catch {
      // ignore
    }
  };

  target.addEventListener('error', (ev: any) => {
    const err = ev?.error;
    report(err?.message ?? ev?.message ?? 'Script error', err?.stack ?? '');
  });
  target.addEventListener('unhandledrejection', (ev: any) => {
    const reason = ev?.reason;
    const msg = reason instanceof Error || (reason && typeof reason === 'object') ? (reason as any).message : reason;
    const prefix = isPermissionDenied(reason) ? 'permission-denied: ' : 'unhandledrejection: ';
    report(prefix + String(msg ?? ''), (reason as any)?.stack ?? '');
  });

  // Caught FirebaseError permission-denied: App.tsx logs every caught failure
  // via console.error('<context>:', err). Hook that instead of 40+ call sites.
  const original = consoleObj.error;
  const patched = (...args: any[]) => {
    original.apply(consoleObj, args);
    const err = args.find(isPermissionDenied);
    if (!err) return;
    const context = typeof args[0] === 'string' ? args[0] : '';
    report(`permission-denied: ${context} ${err.message ?? ''}`.trim(), err.stack ?? '');
  };
  consoleObj.error = patched;
  return () => {
    if (consoleObj.error === patched) consoleObj.error = original;
  };
}
