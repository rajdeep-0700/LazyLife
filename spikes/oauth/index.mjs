import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { exec } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8788;
const REDIRECT_URI = `http://localhost:${PORT}/callback`;
const TOKENS_PATH = path.join(DIR, 'tokens.json');
const URL_PATH = path.join(DIR, 'auth-url.txt');

function readEnv() {
  const p = path.join(DIR, '.env');
  if (!fs.existsSync(p)) return {};
  const out = {};
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
  }
  return out;
}

const env = readEnv();
const CLIENT_ID = env.GOOGLE_CLIENT_ID;
const CLIENT_SECRET = env.GOOGLE_CLIENT_SECRET;

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error('Missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET.');
  console.error('Copy .env.example to .env and fill both values.');
  process.exit(1);
}

const SCOPES = [
  'openid',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/classroom.courses.readonly',
  'https://www.googleapis.com/auth/classroom.coursework.me.readonly',
  'https://www.googleapis.com/auth/classroom.announcements.readonly',
  'https://www.googleapis.com/auth/classroom.student-submissions.me.readonly',
];

function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function tokenRequest(params) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { ok: res.ok, status: res.status, json };
}

async function api(url, accessToken) {
  const res = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { ok: res.ok, status: res.status, json };
}

function showError(label, r) {
  console.log(`\nFAIL ${label} (HTTP ${r.status})`);
  const j = r.json;
  const detail = j.error_description || j.error?.message || j.error || j.raw || j;
  console.log(typeof detail === 'string' ? detail : JSON.stringify(detail, null, 2));
  if (j.error === 'admin_policy_enforced' || String(detail).includes('admin_policy_enforced')) {
    console.log('\nThis is the admin block. The college Workspace policy refuses the app.');
  }
  if (j.error === 'invalid_grant') {
    console.log('\nThis is the expired or revoked refresh token. Re-run without --refresh.');
  }
}

async function runChecks(accessToken) {
  console.log('\n--- Gmail ---');
  const profile = await api('https://gmail.googleapis.com/gmail/v1/users/me/profile', accessToken);
  if (!profile.ok) {
    showError('Gmail profile', profile);
  } else {
    console.log(`Account: ${profile.json.emailAddress}`);
    console.log(`Messages total: ${profile.json.messagesTotal}`);
  }

  if (profile.ok) {
    const list = await api(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=5',
      accessToken
    );
    if (!list.ok) {
      showError('Gmail message list', list);
    } else {
      const ids = (list.json.messages || []).map((m) => m.id);
      console.log(`Fetched ${ids.length} recent message ids.`);
      for (const id of ids.slice(0, 3)) {
        const msg = await api(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
          accessToken
        );
        if (!msg.ok) {
          showError(`Gmail message ${id}`, msg);
          continue;
        }
        const headers = Object.fromEntries(
          (msg.json.payload?.headers || []).map((h) => [h.name.toLowerCase(), h.value])
        );
        console.log(`- ${headers.subject || '(no subject)'} | ${headers.from || '?'} | ${headers.date || '?'}`);
      }
    }
  }

  console.log('\n--- Classroom ---');
  const courses = await api('https://classroom.googleapis.com/v1/courses?pageSize=10', accessToken);
  if (!courses.ok) {
    showError('Classroom courses', courses);
    return;
  }
  const list = courses.json.courses || [];
  console.log(`Courses visible: ${list.length}`);
  for (const c of list) {
    console.log(`- ${c.name} (${c.id}) ${c.courseState}`);
  }
  if (!list.length) return;

  const course = list[0];
  const work = await api(
    `https://classroom.googleapis.com/v1/courses/${course.id}/courseWork?pageSize=5`,
    accessToken
  );
  if (!work.ok) {
    showError('Classroom coursework', work);
    return;
  }
  const items = work.json.courseWork || [];
  console.log(`\nCoursework in "${course.name}": ${items.length}`);
  for (const w of items) {
    const due = w.dueDate
      ? `${w.dueDate.year}-${String(w.dueDate.month).padStart(2, '0')}-${String(w.dueDate.day).padStart(2, '0')}`
      : 'no due date';
    console.log(`- ${w.title} | ${w.state} | ${due}`);
  }
  if (!items.length) return;

  const cw = items[0];
  const subs = await api(
    `https://classroom.googleapis.com/v1/courses/${course.id}/courseWork/${cw.id}/studentSubmissions?pageSize=5`,
    accessToken
  );
  if (!subs.ok) {
    showError('Classroom submissions', subs);
    return;
  }
  const s = (subs.json.studentSubmissions || [])[0];
  console.log(`\nSubmission state for "${cw.title}": ${s ? s.state : 'none'}`);
}

if (process.argv.includes('--refresh')) {
  if (!fs.existsSync(TOKENS_PATH)) {
    console.error('No tokens.json yet. Run the consent flow first.');
    process.exit(1);
  }
  const saved = JSON.parse(fs.readFileSync(TOKENS_PATH, 'utf8'));
  const r = await tokenRequest({
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    grant_type: 'refresh_token',
    refresh_token: saved.refresh_token,
  });
  if (!r.ok) {
    showError('Refresh', r);
    process.exit(1);
  }
  console.log(`Refresh OK. New access token expires in ${r.json.expires_in}s.`);
  const p = await api('https://gmail.googleapis.com/gmail/v1/users/me/profile', r.json.access_token);
  console.log(p.ok ? `Still authorized for ${p.json.emailAddress}.` : `Profile call failed: ${p.status}`);
  process.exit(0);
}

const state = b64url(crypto.randomBytes(16));
const verifier = b64url(crypto.randomBytes(48));
const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());

const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
authUrl.searchParams.set('client_id', CLIENT_ID);
authUrl.searchParams.set('redirect_uri', REDIRECT_URI);
authUrl.searchParams.set('response_type', 'code');
authUrl.searchParams.set('scope', SCOPES.join(' '));
authUrl.searchParams.set('access_type', 'offline');
authUrl.searchParams.set('prompt', 'consent');
authUrl.searchParams.set('state', state);
authUrl.searchParams.set('code_challenge', challenge);
authUrl.searchParams.set('code_challenge_method', 'S256');

fs.writeFileSync(URL_PATH, authUrl.toString(), 'utf8');

console.log('Open this URL if the browser does not open by itself:\n');
console.log(authUrl.toString());
console.log('\nWaiting for the callback on ' + REDIRECT_URI + ' ...');

const command =
  process.platform === 'win32' ? `start "" "${authUrl.toString()}"` : `open "${authUrl.toString()}"`;
exec(command, () => {});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname !== '/callback') {
    res.writeHead(404).end('not here');
    return;
  }

  const err = url.searchParams.get('error');
  if (err) {
    res.writeHead(200, { 'content-type': 'text/html' }).end(`<h1>Failed</h1><p>${err}</p>`);
    console.log(`\nConsent failed: ${err}`);
    server.close();
    process.exitCode = 1;
    return;
  }

  if (url.searchParams.get('state') !== state) {
    res.writeHead(400).end('state mismatch');
    console.log('\nState mismatch. Aborting.');
    server.close();
    process.exitCode = 1;
    return;
  }

  const code = url.searchParams.get('code');
  const r = await tokenRequest({
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    code,
    grant_type: 'authorization_code',
    redirect_uri: REDIRECT_URI,
    code_verifier: verifier,
  });

  if (!r.ok) {
    res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Token exchange failed</h1>');
    showError('Token exchange', r);
    server.close();
    process.exitCode = 1;
    return;
  }

  fs.writeFileSync(
    TOKENS_PATH,
    JSON.stringify(
      {
        obtained_at: new Date().toISOString(),
        access_token: r.json.access_token,
        expires_in: r.json.expires_in,
        id_token: r.json.id_token || null,
        refresh_token: r.json.refresh_token || null,
        scope: r.json.scope,
        token_type: r.json.token_type,
      },
      null,
      2
    ),
    'utf8'
  );

  res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Done. Close this tab.</h1>');
  server.close();

  console.log('\n--- Tokens ---');
  console.log(`Access token expires in: ${r.json.expires_in}s`);
  console.log(`Refresh token issued: ${r.json.refresh_token ? 'YES' : 'NO (re-consent with prompt=consent)'}`);
  console.log(`Granted scopes: ${r.json.scope}`);

  await runChecks(r.json.access_token);
  console.log('\n--- Done ---');
  console.log('tokens.json saved locally. Never commit it.');
});

server.listen(PORT, () => {
  console.log(`Callback server on http://localhost:${PORT}/callback`);
});
