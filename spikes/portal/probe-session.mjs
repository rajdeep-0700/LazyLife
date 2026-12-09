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

async function post(label, p, body) {
  const t0 = Date.now();
  try {
    const r = await fetch(API + p, { method: 'POST', headers, body: JSON.stringify(body) });
    const txt = await r.text();
    console.log(`\n### ${label} ${p}: ${r.status} ${Date.now() - t0}ms bytes=${txt.length}`);
    if (!txt) return null;
    try {
      const j = JSON.parse(txt);
      console.log('status:', JSON.stringify(j.status));
      const keys = j.response && typeof j.response === 'object' ? Object.keys(j.response) : [];
      console.log('response keys:', keys.join(', '));
      console.log('body:', txt.slice(0, 1400));
      return j;
    } catch {
      console.log('non-JSON:', txt.slice(0, 300));
      return null;
    }
  } catch (e) {
    console.log(`\n### ${label}: ERROR ${String(e)}`);
    return null;
  }
}

await post('attendance', '/StudentClassAttendance/getstudentsubjectpersentage', {
  instituteid: session.instituteid,
  enrollmentno: session.enrollmentno,
});

await post('attendance-alt', '/StudentClassAttendance/getstudentattendancedetail', {
  instituteid: session.instituteid,
  enrollmentno: session.enrollmentno,
});

const refresh = await post('refresh', '/token/refreshTokenRequest', {
  username: session.username,
  tokendate: session.tokendate,
});
if (refresh?.response?.token) {
  console.log('\nREFRESH ISSUED A NEW TOKEN, length', String(refresh.response.token).length);
}
