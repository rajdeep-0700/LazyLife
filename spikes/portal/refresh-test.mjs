import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const session = JSON.parse(fs.readFileSync(path.join(DIR, 'session.json'), 'utf8'));
const cookiePath = path.join(DIR, 'cookies.txt');
const cookie = fs.existsSync(cookiePath) ? fs.readFileSync(cookiePath, 'utf8').trim() : '';
const API = 'https://webportal.jiit.ac.in:6011/StudentPortalAPI';

const names = cookie
  .split(';')
  .map((p) => p.trim().split('=')[0])
  .filter(Boolean);
console.log('cookie bytes:', cookie.length, 'names:', names.join(', '));

const base = {
  'content-type': 'application/json',
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  origin: 'https://webportal.jiit.ac.in:6011',
  referer: 'https://webportal.jiit.ac.in:6011/studentportal/',
  cookie,
};

async function post(label, p, body, extra = {}) {
  const r = await fetch(API + p, {
    method: 'POST',
    headers: { ...base, ...extra },
    body: JSON.stringify(body),
  });
  const txt = await r.text();
  let j = null;
  try {
    j = JSON.parse(txt);
  } catch {
    /* ignore */
  }
  console.log(`\n### ${label}: ${r.status} bytes=${txt.length}`);
  if (j?.status) console.log('status:', JSON.stringify(j.status));
  console.log('body:', txt.slice(0, 500));
  return j;
}

// Is the captured token still alive?
const withToken = { authorization: `Bearer ${session.token}` };
const att1 = await post(
  'attendance with old token',
  '/StudentClassAttendance/getstudentInforegistrationforattendence',
  { instituteid: session.instituteid },
  withToken
);
console.log('old token alive:', att1?.status?.responseStatus === 'Success');

// Refresh with cookie context
const r1 = await post(
  'refresh cookie+bearer',
  '/token/refreshTokenRequest',
  { username: session.username, tokendate: session.tokendate },
  withToken
);
const newToken = r1?.response?.token;

if (newToken) {
  console.log('NEW TOKEN length', String(newToken).length);
  const att2 = await post(
    'attendance with refreshed token',
    '/StudentClassAttendance/getstudentInforegistrationforattendence',
    { instituteid: session.instituteid },
    { authorization: `Bearer ${newToken}` }
  );
  console.log('refreshed token works:', att2?.status?.responseStatus === 'Success');
  if (att2?.status?.responseStatus === 'Success') {
    const payload = JSON.parse(Buffer.from(String(newToken).split('.')[1], 'base64url').toString('utf8'));
    const hrs = ((payload.exp - payload.iat) / 3600).toFixed(1);
    console.log('new token ttl hours:', hrs, 'exp:', new Date(payload.exp * 1000).toISOString());
    fs.writeFileSync(
      path.join(DIR, 'session.json'),
      JSON.stringify({ ...session, token: newToken, obtained_at: new Date().toISOString() }, null, 2),
      'utf8'
    );
    console.log('session.json updated with refreshed token.');
  }
} else {
  // Try once without bearer, and once without username
  await post('refresh cookie only', '/token/refreshTokenRequest', {
    username: session.username,
    tokendate: session.tokendate,
  });
}
