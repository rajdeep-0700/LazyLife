import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const session = JSON.parse(fs.readFileSync(path.join(DIR, 'session.json'), 'utf8'));
const API = 'https://webportal.jiit.ac.in:6011/StudentPortalAPI';
const headers = {
  'content-type': 'application/json',
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  origin: 'https://webportal.jiit.ac.in:6011',
  referer: 'https://webportal.jiit.ac.in:6011/studentportal/',
};

const payload = JSON.parse(Buffer.from(session.token.split('.')[1], 'base64url').toString('utf8'));
const waitMs = Math.max(0, payload.exp * 1000 + 120_000 - Date.now());
console.log('token exp:', new Date(payload.exp * 1000).toISOString());
console.log('sleeping minutes:', (waitMs / 60000).toFixed(1));

await new Promise((res) => setTimeout(res, waitMs));

const log = [];
async function call(label, p, body) {
  const r = await fetch(API + p, {
    method: 'POST',
    headers: { ...headers, authorization: `Bearer ${session.token}` },
    body: JSON.stringify(body),
  });
  const t = await r.text();
  let j = null;
  try {
    j = JSON.parse(t);
  } catch {}
  const line = { label, status: r.status, bytes: t.length, body: t.slice(0, 400) };
  log.push(line);
  console.log(JSON.stringify(line));
  return j;
}

const att = await call('attendance expired token', '/StudentClassAttendance/getstudentInforegistrationforattendence', {
  instituteid: session.instituteid,
});
console.log('expired token still accepted:', att?.status?.responseStatus === 'Success');

const usernames = [...new Set([session.username, session.enrollmentno, session.userid].filter(Boolean))];
let newToken = null;
for (const username of usernames) {
  const j = await call(`refresh as ${username}`, '/token/refreshTokenRequest', {
    username,
    tokendate: session.tokendate,
  });
  if (j?.response?.token) {
    newToken = j.response.token;
    break;
  }
}

if (newToken) {
  const p = JSON.parse(Buffer.from(String(newToken).split('.')[1], 'base64url').toString('utf8'));
  const ttl = ((p.exp - p.iat) / 3600).toFixed(2);
  const verify = await fetch(API + '/StudentClassAttendance/getstudentInforegistrationforattendence', {
    method: 'POST',
    headers: { ...headers, authorization: `Bearer ${newToken}` },
    body: JSON.stringify({ instituteid: session.instituteid }),
  }).then((r) => r.text());
  log.push({ label: 'refreshed token verify', ok: verify.includes('Success'), ttl });
  fs.writeFileSync(
    path.join(DIR, 'session.json'),
    JSON.stringify({ ...session, token: newToken, obtained_at: new Date().toISOString() }, null, 2),
    'utf8'
  );
} else {
  log.push({ label: 'refresh result', newToken: false });
}

fs.writeFileSync(path.join(DIR, 'refresh-after-expiry.json'), JSON.stringify(log, null, 2), 'utf8');
console.log('done');
