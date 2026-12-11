import { runClassroomJob } from './classroom';
import { runGmailJob } from './gmail';
import { appUrl, publishNtfy } from './notify';
import { isValidPortalPayload, parseThresholdPercent, readAttendanceSummary, runPortalHook, runAttendanceStaleNudge } from './portal';
import { bookmarkletHref } from '../portal/snippet.ts';
import type { Env, GoogleTokens, GoogleUser, Session } from './types';

const VERSION = '0.4.0';

const JOBS: Record<string, string> = {
  '*/10 * * * *': 'gmail',
  '*/30 * * * *': 'classroom',
  '30 2 * * *': 'digest',
};

const SESSION_COOKIE = 'll_session';
const STATE_COOKIE = 'll_state';
const SESSION_TTL = 60 * 60 * 24 * 30;

const SCOPES = [
  'openid',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/classroom.courses.readonly',
  'https://www.googleapis.com/auth/classroom.coursework.me.readonly',
  'https://www.googleapis.com/auth/classroom.announcements.readonly',
  'https://www.googleapis.com/auth/classroom.student-submissions.me.readonly',
];

const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'x-robots-tag': 'noindex, nofollow',
  'strict-transport-security': 'max-age=31536000',
  'permissions-policy': 'geolocation=(), camera=(), microphone=()',
};

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      ...SECURITY_HEADERS,
      ...extra,
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: {
      ...SECURITY_HEADERS,
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': CSP,
    },
  });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function b64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function hmac(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value));
  return b64url(new Uint8Array(signature));
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      out[key] = part.slice(index + 1).trim();
    }
  }
  return out;
}

function cookie(
  name: string,
  value: string,
  opts: { maxAge?: number; path?: string; secure?: boolean } = {}
): string {
  const parts = [`${name}=${value}`, `Path=${opts.path ?? '/'}`, 'HttpOnly', 'SameSite=Lax'];
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${opts.maxAge}`);
  if (opts.secure) parts.push('Secure');
  return parts.join('; ');
}

function isSecure(request: Request): boolean {
  return new URL(request.url).protocol === 'https:';
}

async function createSessionCookie(env: Env, email: string, secure: boolean): Promise<string> {
  const session: Session = { email, exp: Math.floor(Date.now() / 1000) + SESSION_TTL };
  const payload = b64url(new TextEncoder().encode(JSON.stringify(session)));
  const signature = await hmac(env.SESSION_SECRET ?? '', payload);
  return cookie(SESSION_COOKIE, `${payload}.${signature}`, {
    maxAge: SESSION_TTL,
    secure,
  });
}

async function readSession(request: Request, env: Env): Promise<Session | null> {
  if (!env.SESSION_SECRET) return null;
  const raw = parseCookies(request.headers.get('cookie'))[SESSION_COOKIE];
  if (!raw) return null;

  const split = raw.indexOf('.');
  if (split === -1) return null;

  const payload = raw.slice(0, split);
  const signature = raw.slice(split + 1);
  const expected = await hmac(env.SESSION_SECRET, payload);
  if (!timingSafeEqual(signature, expected)) return null;

  try {
    const session = JSON.parse(new TextDecoder().decode(b64urlDecode(payload))) as Session;
    if (!session.email || !Number.isFinite(session.exp)) return null;
    if (session.exp <= Math.floor(Date.now() / 1000)) return null;
    return session;
  } catch {
    return null;
  }
}

function redirect(location: string, extra: Record<string, string> = {}): Response {
  return new Response(null, {
    status: 302,
    headers: { ...SECURITY_HEADERS, ...extra, location },
  });
}

function callbackUrl(request: Request): string {
  return new URL('/auth/callback', request.url).toString();
}

function authReady(env: Env): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.ALLOWED_EMAIL && env.SESSION_SECRET);
}

function loginPage(env: Env, error?: string): Response {
  if (!authReady(env)) {
    const missing = [
      !env.GOOGLE_CLIENT_ID && 'GOOGLE_CLIENT_ID',
      !env.GOOGLE_CLIENT_SECRET && 'GOOGLE_CLIENT_SECRET',
      !env.ALLOWED_EMAIL && 'ALLOWED_EMAIL',
      !env.SESSION_SECRET && 'SESSION_SECRET',
    ]
      .filter(Boolean)
      .join(', ');

    return html(
      `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Setup needed · LazyLife</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px;
    background: #f6f5f1; color: #1c1f1d;
    font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  .card { width: 100%; max-width: 420px; background: #fff; border: 1px solid #e3e1d9;
    border-radius: 18px; padding: 26px; box-shadow: 0 8px 24px -16px rgb(28 31 29 / 0.28); }
  h1 { font-size: 23px; letter-spacing: -0.02em; margin: 0 0 8px; }
  p { color: #4d5550; line-height: 1.55; margin: 0; }
  code { background: #f1f0ea; padding: 2px 6px; border-radius: 6px; font-size: 13px; }
</style>
</head>
<body>
  <div class="card">
    <h1>Setup is incomplete</h1>
    <p>Missing Worker secrets: <code>${escapeHtml(missing || 'unknown')}</code>. Add them with
    <code>wrangler secret put</code>, then reload.</p>
  </div>
</body>
</html>`,
      500
    );
  }

  return html(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Sign in · LazyLife</title>
<meta name="theme-color" content="#0f6b5c">
<style>
  :root {
    color-scheme: light dark;
    --bg: #f6f5f1; --surface: #fff; --ink: #1c1f1d; --ink-2: #4d5550; --ink-3: #7b847e;
    --line: #e3e1d9; --accent: #0f6b5c; --accent-ink: #fff; --danger: #a33a2b;
    --danger-soft: #f8e7e3;
  }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #121513; --surface: #1b1f1c; --ink: #eef0ec; --ink-2: #b6bdb7;
      --ink-3: #8a938c; --line: #2c322d; --accent: #5fc0aa; --accent-ink: #08201a;
      --danger: #f0917f; --danger-soft: #35211d; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100dvh; display: flex; align-items: center; justify-content: center;
    padding: 24px; background: var(--bg); color: var(--ink);
    font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    -webkit-font-smoothing: antialiased; }
  .wrap { width: 100%; max-width: 400px; }
  .brand { display: flex; align-items: center; gap: 10px; margin-bottom: 18px; padding-left: 2px; }
  .mark { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 9px;
    background: var(--accent); color: var(--accent-ink); font-size: 12px; font-weight: 700; }
  .name { font-size: 17px; font-weight: 650; letter-spacing: -0.01em; }
  .card { background: var(--surface); border: 1px solid var(--line); border-radius: 18px;
    padding: 26px 22px; box-shadow: 0 8px 24px -16px rgb(28 31 29 / 0.28); }
  h1 { font-size: 27px; font-weight: 680; letter-spacing: -0.025em; margin: 0 0 6px; }
  .lede { color: var(--ink-2); font-size: 15px; line-height: 1.5; margin: 0 0 20px; }
  .btn { display: flex; align-items: center; justify-content: center; min-height: 48px;
    border-radius: 13px; background: var(--accent); color: var(--accent-ink);
    font-size: 15px; font-weight: 620; text-decoration: none; }
  .btn:active { transform: scale(0.99); }
  .hint { color: var(--ink-3); font-size: 12.5px; line-height: 1.5; margin: 14px 0 0; text-align: center; }
  .error { background: var(--danger-soft); color: var(--danger); border-radius: 12px;
    padding: 11px 13px; font-size: 13.5px; line-height: 1.45; margin: 0 0 16px; }
  .foot { color: var(--ink-3); font-size: 12px; text-align: center; margin: 16px 0 0; }
</style>
</head>
<body>
  <main class="wrap">
    <div class="brand"><span class="mark">LL</span><span class="name">LazyLife</span></div>
    <div class="card">
      <h1>Sign in</h1>
      <p class="lede">Use your JIIT Google account. This also connects Gmail and Classroom.</p>
      ${error ? `<p class="error">${escapeHtml(error)}</p>` : ''}
      <a class="btn" href="/auth/login">Continue with Google</a>
      <p class="hint">Only ${escapeHtml(env.ALLOWED_EMAIL ?? '')} can open this app.</p>
    </div>
    <p class="foot">One person's app. No accounts, no sharing, no analytics.</p>
  </main>
</body>
</html>`
  );
}

async function authLogin(request: Request, env: Env): Promise<Response> {
  if (!authReady(env)) return loginPage(env);

  const state = randomToken(24);
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', env.GOOGLE_CLIENT_ID ?? '');
  url.searchParams.set('redirect_uri', callbackUrl(request));
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', SCOPES.join(' '));
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('state', state);

  if (new URL(request.url).searchParams.get('reconnect') === '1') {
    url.searchParams.set('prompt', 'consent');
  } else {
    try {
      const existing = await env.DB.prepare(
        'SELECT refresh_token, last_error, scope FROM oauth WHERE provider = ?'
      )
        .bind('google')
        .first<{
          refresh_token: string | null;
          last_error: string | null;
          scope: string | null;
        }>();
      const granted = new Set((existing?.scope ?? '').split(/\s+/).filter(Boolean));
      const missingScope = SCOPES.some((scope) => !granted.has(scope));
      if (
        !existing?.refresh_token ||
        existing.last_error?.startsWith('invalid_grant') ||
        missingScope
      ) {
        url.searchParams.set('prompt', 'consent');
      }
    } catch {
      url.searchParams.set('prompt', 'consent');
    }
  }

  return redirect(url.toString(), {
    'set-cookie': cookie(STATE_COOKIE, state, {
      maxAge: 600,
      path: '/auth',
      secure: isSecure(request),
    }),
  });
}

async function authCallback(request: Request, env: Env): Promise<Response> {
  if (!authReady(env)) return loginPage(env);

  const url = new URL(request.url);
  const oauthError = url.searchParams.get('error');
  if (oauthError) return loginPage(env, `Google returned: ${oauthError}`);

  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const expected = parseCookies(request.headers.get('cookie'))[STATE_COOKIE];

  if (!code || !state || !expected || !timingSafeEqual(state, expected)) {
    return loginPage(env, 'That sign-in link expired or was invalid. Try again.');
  }

  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID ?? '',
      client_secret: env.GOOGLE_CLIENT_SECRET ?? '',
      redirect_uri: callbackUrl(request),
      grant_type: 'authorization_code',
    }),
  });

  const tokens = (await tokenResponse.json()) as GoogleTokens;
  if (!tokenResponse.ok || !tokens.access_token) {
    return loginPage(
      env,
      tokens.error_description ?? tokens.error ?? 'Google did not return an access token.'
    );
  }

  const userResponse = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
    headers: { authorization: `Bearer ${tokens.access_token}` },
  });
  const user = (await userResponse.json()) as GoogleUser;

  if (!userResponse.ok || !user.email) {
    return loginPage(env, 'Could not read the Google profile. Try again.');
  }
  if (!user.verified_email) {
    return loginPage(env, 'Google has not verified that email address.');
  }
  if (user.email.toLowerCase() !== (env.ALLOWED_EMAIL ?? '').toLowerCase()) {
    return loginPage(env, 'That Google account is not allowed.');
  }

  try {
    await env.DB.prepare(
      `INSERT INTO oauth (provider, email, refresh_token, scope, updated_at)
       VALUES ('google', ?, ?, ?, ?)
       ON CONFLICT(provider) DO UPDATE SET
         email = excluded.email,
         refresh_token = COALESCE(excluded.refresh_token, oauth.refresh_token),
         scope = excluded.scope,
         updated_at = excluded.updated_at`
    )
      .bind(user.email, tokens.refresh_token ?? null, tokens.scope ?? null, Date.now())
      .run();
  } catch {
    return loginPage(env, 'Signed in, but the database write failed. Try again.');
  }

  const secure = isSecure(request);
  const sessionCookie = await createSessionCookie(env, user.email, secure);
  const clearState = cookie(STATE_COOKIE, '', { maxAge: 0, path: '/auth', secure });

  const headers = new Headers({ ...SECURITY_HEADERS, location: '/' });
  headers.append('set-cookie', sessionCookie);
  headers.append('set-cookie', clearState);
  return new Response(null, { status: 302, headers });
}

function authLogout(request: Request): Response {
  const secure = isSecure(request);
  return redirect('/login', {
    'set-cookie': cookie(SESSION_COOKIE, '', { maxAge: 0, secure }),
  });
}

async function handleAuth(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET') {
    return json({ error: 'method_not_allowed' }, 405, { allow: 'GET' });
  }

  switch (new URL(request.url).pathname) {
    case '/auth/login':
      return authLogin(request, env);
    case '/auth/callback':
      return authCallback(request, env);
    case '/auth/logout':
      return authLogout(request);
    default:
      return json({ error: 'not_found' }, 404);
  }
}

async function health(env: Env): Promise<Response> {
  let dbOk = false;
  let dbError: string | null = null;

  try {
    const row = await env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();
    dbOk = row?.ok === 1;
  } catch (error) {
    dbError = error instanceof Error ? error.message : String(error);
  }

  return json(
    {
      ok: dbOk,
      service: 'lazylife',
      version: VERSION,
      time: new Date().toISOString(),
      checks: { db: dbOk ? 'ok' : 'error' },
      config: {
        auth: authReady(env),
        ntfy: Boolean(env.NTFY_TOPIC),
        ntfyAuth: Boolean(env.NTFY_TOKEN),
        appUrl: Boolean(env.APP_URL),
        heartbeat: Boolean(env.HEALTHCHECK_URL),
      },
      ...(dbError ? { error: dbError.slice(0, 200) } : {}),
    },
    dbOk ? 200 : 503
  );
}

async function ntfyTest(request: Request, env: Env): Promise<Response> {
  if (!env.NTFY_TOPIC) {
    return json({ ok: false, error: 'NTFY_TOPIC is not configured' }, 400);
  }

  const link = appUrl(env, request);
  const response = await publishNtfy(env, {
    title: 'LazyLife test alert',
    body: 'If this reached your phone, alerts are wired correctly.',
    priority: 5,
    tags: 'test_tube',
    ...(link ? { click: link } : {}),
  });

  const text = await response.text();
  return json(
    { ok: response.ok, status: response.status, ntfy: text.slice(0, 200) },
    response.ok ? 200 : 502
  );
}

async function handleApi(request: Request, env: Env, session: Session): Promise<Response> {
  const path = new URL(request.url).pathname;

  if (path === '/api/session') {
    if (request.method !== 'GET') {
      return json({ error: 'method_not_allowed' }, 405, { allow: 'GET' });
    }
    return json({ ok: true, email: session.email });
  }

  if (path === '/api/ntfy-test') {
    if (request.method !== 'POST') {
      return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
    }
    return ntfyTest(request, env);
  }

  if (path === '/api/mail') {
    if (request.method !== 'GET') {
      return json({ error: 'method_not_allowed' }, 405, { allow: 'GET' });
    }

    const url = new URL(request.url);
    const requested = Number(url.searchParams.get('limit') ?? '50');
    const limit = Number.isFinite(requested)
      ? Math.min(Math.max(Math.trunc(requested), 1), 200)
      : 50;
    const category = url.searchParams.get('category');

    const rows = category
      ? await env.DB.prepare(
          `SELECT id, from_addr, from_name, subject, snippet, received_at, category, is_urgent
           FROM emails WHERE category = ? ORDER BY received_at DESC LIMIT ?`
        )
          .bind(category, limit)
          .all()
      : await env.DB.prepare(
          `SELECT id, from_addr, from_name, subject, snippet, received_at, category, is_urgent
           FROM emails ORDER BY received_at DESC LIMIT ?`
        )
          .bind(limit)
          .all();

    const sync = await env.DB.prepare(
      'SELECT status, last_run_at, last_success_at, error FROM sync_state WHERE job = ?'
    )
      .bind('gmail')
      .first<{
        status: string;
        last_run_at: number | null;
        last_success_at: number | null;
        error: string | null;
      }>();

    const oauth = await env.DB.prepare(
      'SELECT last_error FROM oauth WHERE provider = ?'
    )
      .bind('google')
      .first<{ last_error: string | null }>();

    const reconnect =
      sync?.status === 'reconnect' || Boolean(oauth?.last_error?.startsWith('invalid_grant'));

    return json({ ok: true, items: rows.results ?? [], sync: sync ?? null, reconnect });
  }

  if (path === '/api/alerts') {
    if (request.method !== 'GET') {
      return json({ error: 'method_not_allowed' }, 405, { allow: 'GET' });
    }

    const url = new URL(request.url);
    const requested = Number(url.searchParams.get('limit') ?? '50');
    const limit = Number.isFinite(requested)
      ? Math.min(Math.max(Math.trunc(requested), 1), 200)
      : 50;

    const rows = await env.DB.prepare(
      `SELECT id, dedupe_key, kind, title, priority, link, created_at, sent_at, read_at, error
       FROM alerts ORDER BY created_at DESC LIMIT ?`
    )
      .bind(limit)
      .all();

    return json({ ok: true, items: rows.results ?? [] });
  }

  if (path === '/api/assignments') {
    if (request.method !== 'GET') {
      return json({ error: 'method_not_allowed' }, 405, { allow: 'GET' });
    }

    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const rows = await env.DB.prepare(
      `SELECT id, external_id, course_id, course_name, title, due_at, state, link, source, fetched_at
       FROM assignments
       WHERE due_at IS NULL OR due_at >= ?
       ORDER BY (due_at IS NULL), due_at ASC, title ASC
       LIMIT 300`
    )
      .bind(cutoff)
      .all();

    const sync = await env.DB.prepare(
      'SELECT status, last_run_at, last_success_at, error FROM sync_state WHERE job = ?'
    )
      .bind('classroom')
      .first<{
        status: string;
        last_run_at: number | null;
        last_success_at: number | null;
        error: string | null;
      }>();

    const oauth = await env.DB.prepare(
      'SELECT last_error FROM oauth WHERE provider = ?'
    )
      .bind('google')
      .first<{ last_error: string | null }>();

    const reconnect =
      sync?.status === 'reconnect' || Boolean(oauth?.last_error?.startsWith('invalid_grant'));

    return json({ ok: true, items: rows.results ?? [], sync: sync ?? null, reconnect });
  }

  if (path === '/api/attendance') {
    if (request.method !== 'GET') {
      return json({ error: 'method_not_allowed' }, 405, { allow: 'GET' });
    }

    const summary = await readAttendanceSummary(env);
    const sync = await env.DB.prepare(
      'SELECT status, last_run_at, last_success_at, error FROM sync_state WHERE job = ?'
    )
      .bind('portal')
      .first<{
        status: string;
        last_run_at: number | null;
        last_success_at: number | null;
        error: string | null;
      }>();

    return json({ ok: true, ...summary, sync: sync ?? null });
  }

  if (path === '/api/settings/attendance-threshold') {
    if (request.method !== 'POST') {
      return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
    }

    let percent: unknown = null;
    try {
      const body = (await request.json()) as { percent?: unknown };
      percent = body?.percent;
    } catch {
      percent = null;
    }

    const threshold = parseThresholdPercent(percent);
    if (threshold === null) {
      return json({ ok: false, error: 'invalid_threshold' }, 400);
    }

    await env.DB.prepare(
      `INSERT INTO settings (key, value) VALUES ('attendance_threshold', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    )
      .bind(String(threshold))
      .run();

    return json({ ok: true, threshold });
  }

  if (path === '/api/portal/bookmarklet') {
    if (request.method !== 'GET') {
      return json({ error: 'method_not_allowed' }, 405, { allow: 'GET' });
    }
    if (!env.PORTAL_HOOK_SECRET) {
      return json({ ok: false, error: 'portal_secret_missing' }, 400);
    }

    const hook = `${appUrl(env, request)}/hook/portal/${encodeURIComponent(env.PORTAL_HOOK_SECRET)}`;
    return json({ ok: true, hook, snippet: portalSnippet(hook) });
  }

  if (path === '/api/sync/classroom') {    if (request.method !== 'POST') {
      return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
    }

    const result = await runClassroomJob(env);
    const status =
      result.status === 'ok' || result.status === 'partial'
        ? 200
        : result.status === 'error'
          ? 502
          : 409;
    return json({ ok: status < 400, ...result }, status);
  }

  if (path === '/api/sync/gmail') {
    if (request.method !== 'POST') {
      return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
    }

    const result = await runGmailJob(env);
    const status =
      result.status === 'ok' || result.status === 'partial'
        ? 200
        : result.status === 'error'
          ? 502
          : 409;
    return json({ ok: status < 400, ...result }, status);
  }

  return json({ error: 'not_found' }, 404);
}

/**
 * The one-tap capture script for a logged-in portal tab. Built server-side so
 * the hook URL (and its secret) never has to be typed or stored on the client.
 */
function portalSnippet(hookUrl: string): string {
  return [
    '(async () => {',
    `  const HOOK = '${hookUrl}';`,
    "  if (!/(^|\\.)jiit\\.ac\\.in$/.test(location.hostname)) {",
    "    alert('LazyLife: open the JIIT portal in this tab, then run this again.');",
    '    return;',
    '  }',
    '  const all = {};',
    "  for (const [label, store] of [['local', localStorage], ['session', sessionStorage]]) {",
    '    for (let i = 0; i < store.length; i += 1) {',
    '      const key = store.key(i);',
    "      all[label + ':' + key] = store.getItem(key) || '';",
    '    }',
    '  }',
    '  let best = null;',
    '  for (const value of Object.values(all)) {',
    '    const match = value.match(/eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+/);',
    '    if (!match) continue;',
    '    let exp = 0;',
    '    try {',
    "      const part = match[0].split('.')[1].replace(/-/g, '+').replace(/_/g, '/');",
    "      const padded = part + '='.repeat((4 - (part.length % 4)) % 4);",
    '      exp = JSON.parse(atob(padded)).exp || 0;',
    '    } catch (error) { exp = 0; }',
    '    if (!best || exp > best.exp) best = { token: match[0], exp };',
    '  }',
    "  if (!best) { alert('LazyLife: no portal token found. Log in to the portal first.'); return; }",
    "  const instituteid = sessionStorage.getItem('instituteid') || localStorage.getItem('instituteid') || '';",
    "  if (!instituteid) { alert('LazyLife: portal institute id missing.'); return; }",
    '  try {',
    '    const response = await fetch(HOOK, {',
    "      method: 'POST',",
    "      headers: { 'content-type': 'text/plain' },",
    '      body: JSON.stringify({ token: best.token, instituteid }),',
    '    });',
    '    const data = await response.json().catch(() => ({}));',
    "    alert(data.ok ? 'LazyLife: attendance saved (' + data.subjects + ' subjects).' : 'LazyLife: ' + (data.error || 'sync failed'));",
    '  } catch (error) {',
    '    // The portal CSP can block cross-origin fetch; fall back to a form POST',
    '    // that lands on the result page in a new tab.',
    "    const form = document.createElement('form');",
    "    form.method = 'POST';",
    '    form.action = HOOK;',
    "    form.target = '_blank';",
    '    for (const [name, value] of Object.entries({ token: best.token, instituteid })) {',
    "      const input = document.createElement('input');",
    "      input.type = 'hidden';",
    '      input.name = name;',
    '      input.value = value;',
    '      form.appendChild(input);',
    '    }',
    '    document.body.appendChild(form);',
    '    form.submit();',
    '    form.remove();',
    '  }',
    '})();',
  ].join('\n');
}

const HOOK_CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
};

/**
 * One-time install page for the bookmarklet. Deliberately plain HTML with no
 * script of its own: our CSP blocks `javascript:` navigations on this origin,
 * so the link must be dragged to the bookmarks bar rather than clicked here.
 * Clicking it is a harmless no-op; running it belongs on the portal tab.
 */
function bookmarkletPage(snippet: string): Response {
  const href = escapeHtml(bookmarkletHref(snippet));

  return html(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Install the bookmark · LazyLife</title>
<meta name="theme-color" content="#0f6b5c">
<style>
  :root {
    color-scheme: light dark;
    --bg: #f6f5f1; --surface: #fff; --ink: #1c1f1d; --ink-2: #4d5550; --ink-3: #7b847e;
    --line: #e3e1d9; --accent: #0f6b5c; --accent-ink: #fff; --warn-soft: #fbf2df; --warn: #7a5510;
  }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #121513; --surface: #1b1f1c; --ink: #eef0ec; --ink-2: #b6bdb7;
      --ink-3: #8a938c; --line: #2c322d; --accent: #5fc0aa; --accent-ink: #08201a;
      --warn-soft: #33290f; --warn: #e8c576; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100dvh; padding: 24px 18px 40px; background: var(--bg);
    color: var(--ink); font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    -webkit-font-smoothing: antialiased; line-height: 1.55; }
  .wrap { max-width: 520px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; }
  .brand { display: flex; align-items: center; gap: 10px; }
  .mark { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px;
    background: var(--accent); color: var(--accent-ink); font-size: 11px; font-weight: 700; }
  .brand-name { font-size: 15px; font-weight: 650; letter-spacing: -0.01em; }
  .card { background: var(--surface); border: 1px solid var(--line); border-radius: 16px; padding: 20px; }
  h1 { font-size: 22px; letter-spacing: -0.02em; margin: 0 0 6px; }
  h2 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--ink-3);
    margin: 20px 0 8px; }
  p { margin: 0; color: var(--ink-2); font-size: 14px; }
  ol { margin: 0; padding-left: 20px; color: var(--ink-2); font-size: 14px; }
  ol li + li { margin-top: 6px; }
  .bm { display: inline-flex; align-items: center; gap: 8px; margin: 4px 0 10px; padding: 12px 20px;
    border-radius: 12px; background: var(--accent); color: var(--accent-ink); font-weight: 650;
    font-size: 15px; text-decoration: none; cursor: grab; }
  .bm:active { cursor: grabbing; }
  .note { font-size: 13px; color: var(--ink-3); }
  ol + .note { margin-top: 10px; }
  .warn { background: var(--warn-soft); color: var(--warn); border-radius: 12px; padding: 12px 14px;
    font-size: 13px; line-height: 1.5; }
  details { border-top: 1px solid var(--line); margin-top: 18px; padding-top: 12px; }
  summary { font-size: 13px; font-weight: 600; color: var(--ink-2); cursor: pointer; }
  textarea { width: 100%; margin-top: 10px; padding: 10px; border-radius: 10px; border: 1px solid var(--line);
    background: var(--bg); color: var(--ink-2); font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px; line-height: 1.5; resize: vertical; }
  a.back { font-size: 13px; color: var(--accent); text-decoration: none; align-self: flex-start; }
</style>
</head>
<body>
  <div class="wrap">
    <div class="brand"><span class="mark">LL</span><span class="brand-name">LazyLife</span></div>

    <div class="card">
      <h1>One-click attendance</h1>
      <p>The portal only trusts a session that lives in your own browser for two to four hours, so
      LazyLife cannot fetch attendance on its own. This bookmark hands the live session over once.
      The session is used in memory and discarded; only the attendance numbers are stored.</p>

      <h2>Desktop browser</h2>
      <a class="bm" href="${href}" draggable="true">LazyLife attendance</a>
      <ol>
        <li>Drag the button above onto your bookmarks bar.</li>
        <li>Log in to the portal in this browser.</li>
        <li>Click the bookmark while the portal tab is open.</li>
      </ol>
      <p class="note">Do not click it here — this page blocks it on purpose. It works on the portal tab.</p>

      <h2>Android</h2>
      <p class="warn">Chrome on Android cannot save or run a bookmarklet, so the sync step needs a
      desktop browser. Viewing attendance on the phone works normally. A Chromium fork that keeps
      <code>javascript:</code> bookmarks can also run it, if you already use one.</p>

      <details>
        <summary>Prefer the console?</summary>
        <p class="note">Paste this into DevTools on the portal tab instead of using the bookmark.</p>
        <textarea readonly rows="8" spellcheck="false">${escapeHtml(snippet)}</textarea>
      </details>
    </div>

    <a class="back" href="/">Back to LazyLife</a>
  </div>
</body>
</html>`
  );
}

async function readHookBody(request: Request): Promise<unknown> {
  const raw = await request.text();
  if (!raw) return null;
  const type = (request.headers.get('content-type') ?? '').toLowerCase();
  if (type.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(raw));
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * JSON result for a fetch call, small HTML result for a plain form POST
 * fallback (used if the portal's CSP blocks cross-origin fetch).
 */
function portalHookResponse(
  request: Request,
  env: Env,
  status: number,
  body: { ok: boolean; error?: string; subjects?: number; alerts?: number }
): Response {
  const wantsHtml = (request.headers.get('accept') ?? '').includes('text/html');
  if (!wantsHtml) {
    return json(body, status, HOOK_CORS);
  }

  const link = `${appUrl(env, request)}/#attendance`;
  const ok = body.ok;
  const heading = ok ? 'Attendance synced' : 'Portal sync failed';
  const detail = ok
    ? `${body.subjects ?? 0} subjects saved${body.alerts ? `, ${body.alerts} alert${body.alerts === 1 ? '' : 's'} sent` : ''}.`
    : body.error === 'invalid_payload'
      ? 'The bookmarklet sent an unexpected payload.'
      : `${body.error ?? 'Unknown error'}. Log into the portal again and re-run the bookmarklet.`;

  return html(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${heading} · LazyLife</title>
<style>
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px;
    background: #f6f5f1; color: #1c1f1d;
    font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  .card { width: 100%; max-width: 380px; background: #fff; border: 1px solid #e3e1d9;
    border-radius: 18px; padding: 24px; }
  h1 { font-size: 21px; letter-spacing: -0.02em; margin: 0 0 8px; }
  p { color: #4d5550; line-height: 1.55; margin: 0 0 18px; font-size: 14.5px; }
  a { display: inline-flex; min-height: 44px; align-items: center; padding: 0 16px;
    border-radius: 12px; background: #0f6b5c; color: #fff; text-decoration: none;
    font-size: 14.5px; font-weight: 600; }
</style>
</head>
<body>
  <main class="card">
    <h1>${heading}</h1>
    <p>${escapeHtml(detail)}</p>
    <a href="${escapeHtml(link)}">Open LazyLife</a>
  </main>
</body>
</html>`,
    status
  );
}

async function handlePortalHook(request: Request, env: Env): Promise<Response> {
  if (!env.PORTAL_HOOK_SECRET) return json({ error: 'not_found' }, 404);

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { ...SECURITY_HEADERS, ...HOOK_CORS },
    });
  }
  if (request.method !== 'POST') {
    return json({ error: 'method_not_allowed' }, 405, { allow: 'POST', ...HOOK_CORS });
  }

  let secret = '';
  try {
    secret = decodeURIComponent(new URL(request.url).pathname.slice('/hook/portal/'.length));
  } catch {
    return json({ error: 'not_found' }, 404);
  }
  if (!timingSafeEqual(secret, env.PORTAL_HOOK_SECRET)) {
    return json({ error: 'not_found' }, 404);
  }

  let payload: unknown = null;
  try {
    payload = await readHookBody(request);
  } catch {
    payload = null;
  }
  if (!isValidPortalPayload(payload)) {
    return portalHookResponse(request, env, 400, { ok: false, error: 'invalid_payload' });
  }

  const result = await runPortalHook(env, payload, Date.now());
  const status = result.status === 'ok' ? 200 : result.status === 'expired' ? 401 : 502;
  return portalHookResponse(request, env, status, {
    ok: result.status === 'ok',
    error: result.error,
    subjects: result.subjects,
    alerts: result.alerts,
  });
}

function isPublicAsset(path: string): boolean {
  return (
    path.startsWith('/assets/') ||
    path.startsWith('/icons/') ||
    path === '/manifest.webmanifest' ||
    path === '/sw.js' ||
    path === '/favicon.ico'
  );
}

async function serveAssets(request: Request, env: Env): Promise<Response> {
  let asset: Response;
  try {
    asset = await env.ASSETS.fetch(request);
  } catch {
    return new Response(
      '<!doctype html><meta name="viewport" content="width=device-width"><h1>UI build missing</h1><p>Run <code>npm run build</code>, then reload.</p>',
      { status: 503, headers: { ...SECURITY_HEADERS, 'content-type': 'text/html; charset=utf-8' } }
    );
  }

  const headers = new Headers(asset.headers);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) headers.set(key, value);

  const path = new URL(request.url).pathname;
  const type = headers.get('content-type') ?? '';

  if (type.includes('text/html')) {
    headers.set('content-security-policy', CSP);
    headers.set('cache-control', 'no-cache');
  } else if (path.startsWith('/assets/')) {
    headers.set('cache-control', 'public, max-age=31536000, immutable');
  } else if (path.startsWith('/icons/')) {
    headers.set('cache-control', 'public, max-age=604800');
  } else if (path === '/sw.js') {
    headers.set('cache-control', 'no-cache');
  }

  return new Response(asset.body, {
    status: asset.status,
    statusText: asset.statusText,
    headers,
  });
}

export default {
  async fetch(request, env, _ctx): Promise<Response> {
    const path = new URL(request.url).pathname;

    if (path === '/login') {
      const session = await readSession(request, env);
      return session ? redirect('/') : loginPage(env);
    }

    if (path.startsWith('/auth/')) {
      return handleAuth(request, env);
    }

    if (path.startsWith('/hook/')) {
      if (path.startsWith('/hook/portal/')) return handlePortalHook(request, env);
      return json({ error: 'not_implemented' }, 501);
    }

    if (path === '/portal/bookmarklet') {
      if (request.method !== 'GET') {
        return json({ error: 'method_not_allowed' }, 405, { allow: 'GET' });
      }
      const session = await readSession(request, env);
      if (!session) return redirect('/login');
      if (!env.PORTAL_HOOK_SECRET) {
        return html(
          '<!doctype html><meta charset="utf-8"><title>Setup needed · LazyLife</title>' +
            '<p>PORTAL_HOOK_SECRET is not set. Add it with ' +
            '<code>wrangler secret put PORTAL_HOOK_SECRET</code>, then reload.</p>',
          500
        );
      }
      const hook = `${appUrl(env, request)}/hook/portal/${encodeURIComponent(env.PORTAL_HOOK_SECRET)}`;
      return bookmarkletPage(portalSnippet(hook));
    }

    if (path === '/api/health') {
      if (request.method !== 'GET') {
        return json({ error: 'method_not_allowed' }, 405, { allow: 'GET' });
      }
      return health(env);
    }

    if (path.startsWith('/api/')) {
      const session = await readSession(request, env);
      if (!session) return json({ error: 'unauthorized' }, 401);
      return handleApi(request, env, session);
    }

    if (isPublicAsset(path)) {
      return serveAssets(request, env);
    }

    const session = await readSession(request, env);
    if (!session) return redirect('/login');

    return serveAssets(request, env);
  },

  async scheduled(controller, env, _ctx): Promise<void> {
    const job = JOBS[controller.cron] ?? 'unknown';
    const now = Date.now();
    console.log(JSON.stringify({ event: 'cron', job, cron: controller.cron, at: new Date(now).toISOString() }));

    try {
      if (job === 'gmail') {
        const result = await runGmailJob(env, now);
        console.log(JSON.stringify({ event: 'gmail-run', ...result }));
      } else if (job === 'classroom') {
        const result = await runClassroomJob(env, now);
        console.log(JSON.stringify({ event: 'classroom-run', ...result }));
      } else if (job === 'digest') {
        const nudges = await runAttendanceStaleNudge(env, now);
        await env.DB.prepare(
          `INSERT INTO sync_state (job, last_run_at, last_success_at, status)
           VALUES (?, ?, ?, 'ok')
           ON CONFLICT(job) DO UPDATE SET
             last_run_at = excluded.last_run_at,
             last_success_at = excluded.last_success_at,
             status = excluded.status`
        )
          .bind(job, now, now)
          .run();
        console.log(JSON.stringify({ event: 'digest-run', nudges }));
      } else {
        await env.DB.prepare(
          `INSERT INTO sync_state (job, last_run_at, status)
           VALUES (?, ?, 'stub')
           ON CONFLICT(job) DO UPDATE SET
             last_run_at = excluded.last_run_at,
             status = excluded.status`
        )
          .bind(job, now)
          .run();
      }
    } catch (error) {
      console.log(
        JSON.stringify({
          event: 'cron-error',
          job,
          error: error instanceof Error ? error.message : String(error),
        })
      );
    }

    if (env.HEALTHCHECK_URL) {
      try {
        await fetch(env.HEALTHCHECK_URL, { method: 'GET' });
      } catch {
        // Heartbeat failures must never break a job.
      }
    }
  },
} satisfies ExportedHandler<Env>;
