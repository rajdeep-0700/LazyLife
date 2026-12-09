import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const s = JSON.parse(fs.readFileSync(path.join(DIR, 'session.json'), 'utf8'));
const API = 'https://webportal.jiit.ac.in:6011/StudentPortalAPI';
const headers = {
  'content-type': 'application/json',
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  origin: 'https://webportal.jiit.ac.in:6011',
  referer: 'https://webportal.jiit.ac.in:6011/studentportal/',
  authorization: `Bearer ${s.token}`,
};

const usernames = [
  s.username,
  '2608030002',
  '2608030002@mail.jiit.ac.in',
  s.enrollmentno,
  'rajdeep chanda',
  'RAJDEEP',
];
for (const username of usernames) {
  for (const tokendate of [s.tokendate, new Date(s.tokendate).toISOString()]) {
    const r = await fetch(API + '/token/refreshTokenRequest', {
      method: 'POST',
      headers,
      body: JSON.stringify({ username, tokendate }),
    });
    const t = await r.text();
    let msg = t.slice(0, 120);
    try {
      msg = JSON.parse(t)?.response?.msg ?? msg;
    } catch {}
    console.log(JSON.stringify(username), '|', tokendate === s.tokendate ? 'stored' : 'iso', '->', r.status, JSON.stringify(msg));
  }
}
