import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..', '..');
const ENV_PATH = path.join(ROOT, 'spikes', 'oauth', '.env');
const TOKENS_PATH = path.join(ROOT, 'spikes', 'oauth', 'tokens.json');
const SESSION_PATH = path.join(DIR, 'session.json');
const LOGIN = 'https://webportal.jiit.ac.in:6013/CLXSSOAPI/token/generate-token-google-signin';

function readEnv(p) {
  const out = {};
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
  }
  return out;
}

const env = readEnv(ENV_PATH);
const tokens = JSON.parse(fs.readFileSync(TOKENS_PATH, 'utf8'));

const refreshRes = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    grant_type: 'refresh_token',
    refresh_token: tokens.refresh_token,
  }),
});
const refresh = await refreshRes.json();
const idToken = refresh.id_token || tokens.id_token;
if (!idToken) {
  console.log('No id_token. Re-run spikes/oauth/index.mjs.');
  process.exit(1);
}

const headers = {
  'content-type': 'application/json',
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  origin: 'https://webportal.jiit.ac.in:6011',
  referer: 'https://webportal.jiit.ac.in:6011/studentportal/',
};

const res = await fetch(LOGIN, {
  method: 'POST',
  headers,
  body: JSON.stringify({ googleToken: idToken, modulename: 'studentportal' }),
});
const text = await res.text();
console.log('login:', res.status, 'bytes:', text.length);
console.log(text.slice(0, 1500));

let body;
try {
  body = JSON.parse(text);
} catch {
  process.exit(1);
}

const r = body.response || {};
if (!r.token) {
  console.log('\nVERDICT: no portal token. Response above is the reason.');
  process.exit(0);
}

fs.writeFileSync(
  SESSION_PATH,
  JSON.stringify(
    {
      obtained_at: new Date().toISOString(),
      token: r.token,
      instituteid: r.instituteid ?? r.value,
      enrollmentno: r.enrollmentno,
      name: r.name,
      clientid: r.clientid,
    },
    null,
    2
  ),
  'utf8'
);
console.log('\nVERDICT: portal token issued. Fields:', Object.keys(r).join(', '));

const API = 'https://webportal.jiit.ac.in:6011/StudentPortalAPI';
const attRes = await fetch(`${API}/StudentClassAttendance/getstudentsubjectpersentage`, {
  method: 'POST',
  headers: { ...headers, authorization: `Bearer ${r.token}` },
  body: JSON.stringify({ instituteid: r.instituteid ?? r.value, enrollmentno: r.enrollmentno }),
});
const attText = await attRes.text();
console.log('attendance:', attRes.status, 'bytes:', attText.length);
console.log(attText.slice(0, 1200));
