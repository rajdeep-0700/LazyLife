import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const session = JSON.parse(fs.readFileSync(path.join(DIR, 'session.json'), 'utf8'));
const API = 'https://webportal.jiit.ac.in:6011/StudentPortalAPI';
const LOG = path.join(DIR, 'token-watch.log');
const headers = {
  'content-type': 'application/json',
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  origin: 'https://webportal.jiit.ac.in:6011',
  referer: 'https://webportal.jiit.ac.in:6011/studentportal/',
  authorization: `Bearer ${session.token}`,
};

const payload = JSON.parse(Buffer.from(session.token.split('.')[1], 'base64url').toString('utf8'));
const issued = payload.iat * 1000;
const targets = [6, 12, 24, 48, 72].map((h) => issued + h * 3600_000);
console.log('token issued:', new Date(issued).toISOString());
console.log('pings at:', targets.map((t) => new Date(t).toISOString()).join(', '));

function log(entry) {
  fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
  console.log(JSON.stringify(entry));
}

for (const t of targets) {
  const wait = t - Date.now();
  if (wait > 0) await new Promise((res) => setTimeout(res, wait));
  let status = 0;
  let ok = false;
  let body = '';
  try {
    const r = await fetch(API + '/StudentClassAttendance/getstudentInforegistrationforattendence', {
      method: 'POST',
      headers,
      body: JSON.stringify({ instituteid: session.instituteid }),
    });
    status = r.status;
    body = (await r.text()).slice(0, 200);
    ok = body.includes('"responseStatus":"Success"');
  } catch (e) {
    body = String(e);
  }
  log({ ping: `${((t - issued) / 3600_000).toFixed(0)}h`, status, ok, body });
  if (!ok) {
    console.log('SESSION DEAD');
    process.exit(0);
  }
}
console.log('all pings passed; token survived 72h');
