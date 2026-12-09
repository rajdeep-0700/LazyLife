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

const info = await post('/StudentClassAttendance/getstudentInforegistrationforattendence', {
  instituteid: session.instituteid,
});
const header = info.json.response.headerlist[0];
const sem = info.json.response.semlist[0];

const detail = await post('/StudentClassAttendance/getstudentattendancedetail', {
  instituteid: session.instituteid,
  stynumber: header.stynumber,
  registrationid: sem.registrationid,
  registrationcode: sem.registrationcode,
});
const list = detail.json.response.studentattendancelist;
console.log('subjects:', list.length);

const subj = list.find((s) => s.Lsubjectcomponentid) || list[0];
const ids = [subj.Lsubjectcomponentid, subj.Tsubjectcomponentid, subj.Psubjectcomponentid].filter(Boolean);

for (const variant of ['LT', 'L', 'T']) {
  const set =
    variant === 'LT'
      ? ids
      : [variant === 'L' ? subj.Lsubjectcomponentid : subj.Tsubjectcomponentid].filter(Boolean);
  const res = await post('/StudentClassAttendance/getstudentsubjectpersentage', {
    instituteid: session.instituteid,
    subjectid: subj.subjectid,
    registrationid: sem.registrationid,
    cmpidkey: set.map((id) => ({ subjectcomponentid: id })),
    subjectcode: subj.individualsubjectcode,
    registrationcode: sem.registrationcode,
  });
  console.log(`\n### ${variant} (${set.length} comps): ${res.status} bytes=${res.text.length}`);
  console.log('status:', JSON.stringify(res.json?.status));
  console.log('body:', res.text.slice(0, 900));
}
