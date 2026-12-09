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
  authorization: `Bearer ${session.token}`,
};

async function post(p, body) {
  const r = await fetch(API + p, { method: 'POST', headers, body: JSON.stringify(body) });
  const txt = await r.text();
  let j = null;
  try {
    j = JSON.parse(txt);
  } catch {
    /* ignore */
  }
  return { status: r.status, text: txt, json: j };
}

const payload = JSON.parse(Buffer.from(session.token.split('.')[1], 'base64url').toString('utf8'));
console.log('iat:', new Date(payload.iat * 1000).toISOString(), 'exp:', new Date(payload.exp * 1000).toISOString());
console.log('ttl hours:', ((payload.exp - payload.iat) / 3600).toFixed(1));
console.log('sub:', payload.sub);

const events = [
  ['TEST-1', 'JIEXV2608A0000001'],
  ['END-TERM', 'JIEXV2610A0000053'],
];
for (const [label, id] of events) {
  for (const reg of ['JIRUM26040000001', '2026ODDSEM']) {
    const res = await post('/studentsttattview/getstudent-examschedule', {
      instituteid: session.instituteid,
      exameventid: id,
      registrationid: reg,
    });
    console.log(`\n### ${label} reg=${reg}: ${res.status} bytes=${res.text.length}`);
    console.log('status:', JSON.stringify(res.json?.status));
    if (res.json?.response) console.log('body:', JSON.stringify(res.json.response).slice(0, 900));
  }
}

console.log('\n--- refresh variants ---');
const variants = [
  { username: session.username, tokendate: session.tokendate },
  { username: session.enrollmentno, tokendate: session.tokendate },
  { username: session.username.toLowerCase(), tokendate: session.tokendate },
  { username: session.username },
  { username: session.username, tokendate: session.tokendate, clientid: '1' },
];
for (const body of variants) {
  const res = await post('/token/refreshTokenRequest', body);
  const msg = res.json?.response?.msg ?? res.text.slice(0, 120);
  console.log(JSON.stringify(Object.keys(body)), '->', res.status, JSON.stringify(msg));
}
