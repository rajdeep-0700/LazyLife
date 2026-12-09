import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const session = JSON.parse(fs.readFileSync(path.join(DIR, 'session.json'), 'utf8'));
const API = 'https://webportal.jiit.ac.in:6011/StudentPortalAPI';
const LOG = path.join(DIR, 'token-watch.log');
const label = process.argv[2] || 'manual';

const headers = {
  'content-type': 'application/json',
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  origin: 'https://webportal.jiit.ac.in:6011',
  referer: 'https://webportal.jiit.ac.in:6011/studentportal/',
  authorization: `Bearer ${session.token}`,
};

const payload = JSON.parse(Buffer.from(session.token.split('.')[1], 'base64url').toString('utf8'));
const ageH = ((Date.now() - payload.iat * 1000) / 3600_000).toFixed(2);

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

const entry = { at: new Date().toISOString(), label, tokenAgeHours: ageH, status, ok, body };
fs.appendFileSync(LOG, JSON.stringify(entry) + '\n');
console.log(JSON.stringify(entry));
process.exit(ok ? 0 : 1);
