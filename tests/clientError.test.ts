// L37: client error beacon — sanitizing, size cap, rate limit, no PII.
import { describe, expect, it } from 'bun:test';
import { Hono } from 'hono';
import {
  CLIENT_ERROR_MAX_BODY_BYTES,
  installErrorBeacon,
  sanitizeClientError,
  type ClientErrorReport,
} from '../src/lib/errorBeacon';
import { CLIENT_ERROR_RATE_LIMIT, createClientErrorHandler } from '../backend-lib/clientError';

const PII_EMAIL = 'crew.member@example.com';
const PII_UID = 'Xk3pQ9vT2mLw8RzN4bYc6Hd1';
const PII_UID_NO_DIGITS = 'XkpQvTmLwRzNbYcHdaQwErTy';
const PII_TASK = 'Count the safe in back office';

describe('sanitizeClientError', () => {
  it('keeps only msg, stack, route, appVersion', () => {
    const out = sanitizeClientError({ msg: 'boom', stack: 'a', route: '/', appVersion: 'abc123', uid: PII_UID, email: PII_EMAIL });
    expect(Object.keys(out).sort()).toEqual(['appVersion', 'msg', 'route', 'stack']);
  });

  it('keeps the first 3 stack lines only', () => {
    const out = sanitizeClientError({ msg: 'x', stack: 'Error: x\n at a (app.js:1)\n at b (app.js:2)\n at c (app.js:3)\n at d (app.js:4)' });
    expect(out.stack.split('\n')).toEqual(['Error: x', 'at a (app.js:1)', 'at b (app.js:2)']);
  });

  it('redacts emails, uids/tokens, quoted user text and URL queries', () => {
    const out = sanitizeClientError({
      msg: `Missing doc for ${PII_UID} (${PII_EMAIL}) titled "${PII_TASK}"`,
      stack: `at x (https://loop.example/assets/app.js?invite=${PII_UID}:1:2)`,
      route: `/join?token=${PII_UID}`,
      appVersion: 'abc123<script>',
    });
    const all = JSON.stringify(out);
    expect(all).not.toContain(PII_UID);
    expect(all).not.toContain(PII_EMAIL);
    expect(all).not.toContain(PII_TASK);
    expect(out.route).toBe('/join');
    expect(out.appVersion).toBe('abc123script');
  });

  it('caps field sizes so any sanitized report fits in the 2 KB body cap', () => {
    const huge = 'word '.repeat(5000);
    const out = sanitizeClientError({ msg: huge, stack: `${huge}\n${huge}\n${huge}\n${huge}`, route: '/' + huge, appVersion: huge });
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(CLIENT_ERROR_MAX_BODY_BYTES);
  });

  it('redacts digit-free uids but keeps plain words', () => {
    const out = sanitizeClientError({ msg: `user ${PII_UID_NO_DIGITS} hit permission-denied in unhandledrejection` });
    expect(out.msg).toBe('user [id] hit permission-denied in unhandledrejection');
  });

  it('tolerates garbage input', () => {
    expect(sanitizeClientError(null).msg).toBe('');
    expect(sanitizeClientError('str').stack).toBe('');
  });
});

function fakeTarget() {
  const handlers: Record<string, (ev: any) => void> = {};
  return {
    target: { addEventListener: (t: string, fn: (ev: any) => void) => { handlers[t] = fn; }, location: { pathname: '/store' } },
    fire: (t: string, ev: any) => handlers[t]?.(ev),
  };
}

describe('installErrorBeacon', () => {
  it('reports window errors, unhandled rejections and caught permission-denied', () => {
    const sent: ClientErrorReport[] = [];
    const { target, fire } = fakeTarget();
    const consoleObj = { error: (..._a: any[]) => {} };
    installErrorBeacon({ target, consoleObj, send: (r) => sent.push(r), appVersion: 'v1' });

    fire('error', { error: new Error('render crash') });
    fire('unhandledrejection', { reason: new Error('network gone') });
    const denied = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied', name: 'FirebaseError' });
    consoleObj.error('Failed to save response:', denied);
    consoleObj.error('Failed to save response:', new Error('other'));

    expect(sent.map((s) => s.msg)).toEqual([
      'render crash',
      'unhandledrejection: network gone',
      'permission-denied: Failed to save response: Missing or insufficient permissions.',
    ]);
    expect(sent.every((s) => s.route === '/store' && s.appVersion === 'v1')).toBe(true);
  });

  it('still calls the original console.error and dedupes repeats', () => {
    const calls: any[][] = [];
    const sent: ClientErrorReport[] = [];
    const { target, fire } = fakeTarget();
    const consoleObj = { error: (...a: any[]) => { calls.push(a); } };
    installErrorBeacon({ target, consoleObj, send: (r) => sent.push(r) });
    consoleObj.error('hello');
    expect(calls).toEqual([['hello']]);
    for (let i = 0; i < 5; i++) fire('error', { error: new Error('same') });
    expect(sent.length).toBe(1);
  });
});

function makeApp(logs: string[], clock = { t: 0 }) {
  const app = new Hono();
  app.post('/api/client-error', createClientErrorHandler({ log: (...a) => logs.push(a.join(' ')), now: () => clock.t }));
  return app;
}

function post(app: Hono, body: string, ip = '1.2.3.4') {
  return app.request('/api/client-error', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body,
  });
}

describe('/api/client-error handler', () => {
  it('logs exactly one sanitized client-error line and returns 204', async () => {
    const logs: string[] = [];
    const res = await post(makeApp(logs), JSON.stringify({ msg: `boom ${PII_EMAIL}`, stack: 's', route: '/x?y=1', appVersion: 'v', uid: PII_UID }));
    expect(res.status).toBe(204);
    expect(logs.length).toBe(1);
    expect(logs[0].startsWith('client-error {')).toBe(true);
    expect(logs[0]).not.toContain(PII_EMAIL);
    expect(logs[0]).not.toContain(PII_UID);
  });

  it('rejects bodies over 2 KB with 413 and logs nothing', async () => {
    const logs: string[] = [];
    const res = await post(makeApp(logs), JSON.stringify({ msg: 'x'.repeat(CLIENT_ERROR_MAX_BODY_BYTES) }));
    expect(res.status).toBe(413);
    expect(logs.length).toBe(0);
  });

  it('rejects invalid JSON with 400', async () => {
    const logs: string[] = [];
    expect((await post(makeApp(logs), 'not json')).status).toBe(400);
    expect(logs.length).toBe(0);
  });

  it('rate-limits ~20/min per IP, independently per IP, and recovers after the window', async () => {
    const logs: string[] = [];
    const clock = { t: 1_000 };
    const app = makeApp(logs, clock);
    const body = JSON.stringify({ msg: 'x' });
    for (let i = 0; i < CLIENT_ERROR_RATE_LIMIT; i++) expect((await post(app, body)).status).toBe(204);
    expect((await post(app, body)).status).toBe(429);
    expect((await post(app, body, '5.6.7.8')).status).toBe(204);
    clock.t += 60_001;
    expect((await post(app, body)).status).toBe(204);
    expect(logs.length).toBe(CLIENT_ERROR_RATE_LIMIT + 2);
  });
});
