// Slice 1 spike: capture real JIIT portal attendance response shapes.
//
// Reads spikes/portal/session.json (gitignored), calls the portal with the
// short-lived bearer token, and writes:
//   spikes/portal/fixtures/raw-*.json   raw responses, private, gitignored
//   spikes/portal/fixtures/schema.json  structural descriptor, no personal values
//
// The token is never printed. Raw fixtures are never printed.
//
// Usage: node spikes/portal/capture-attendance.mjs [session.json]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const SESSION_PATH = process.argv[2] ?? path.join(DIR, 'session.json');
const FIXTURES = path.join(DIR, 'fixtures');
const API = 'https://webportal.jiit.ac.in:6011/StudentPortalAPI';

fs.mkdirSync(FIXTURES, { recursive: true });

const raw = JSON.parse(fs.readFileSync(SESSION_PATH, 'utf8'));
const dump = raw.dump && typeof raw.dump === 'object' ? raw.dump : raw;

// Flatten every storage value, parsing JSON-looking strings, so nested
// keys like { login: '{"instituteid":"..."}' } are searchable.
function pairs(value, out, trail = '') {
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) pairs(child, out, `${trail}${key}.`);
    return out;
  }
  out.push([trail.slice(0, -1), value]);
  return out;
}

const flattened = [];
for (const [key, value] of Object.entries(dump)) {
  let parsed = value;
  if (typeof value === 'string' && /^[[{]/.test(value.trim())) {
    try {
      parsed = JSON.parse(value);
    } catch {
      /* keep string */
    }
  }
  pairs(parsed, flattened, `${key}.`);
}

const firstMatch = (re) => flattened.find(([key]) => re.test(key))?.[1];
const bestMatch = (re, prefix) => {
  const hits = flattened.filter(([key]) => re.test(key));
  const preferred = prefix ? hits.find(([key]) => key.startsWith(prefix)) : undefined;
  return (preferred ?? hits[0])?.[1];
};
const jwtPattern = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/;

// The portal leaves an expired token in local:Token and a fresh one in
// session:Token. Always pick the JWT that expires last, never the first found.
const candidates = [];
for (const [keyPath, value] of flattened) {
  const match = String(value ?? '').match(jwtPattern);
  if (!match) continue;
  let tokenClaims = {};
  try {
    tokenClaims = JSON.parse(Buffer.from(match[0].split('.')[1], 'base64url').toString('utf8'));
  } catch {
    /* ignore */
  }
  candidates.push({
    keyPath,
    token: match[0],
    claims: tokenClaims,
    expiry: Number(tokenClaims.exp) || 0,
  });
}
candidates.sort((a, b) => b.expiry - a.expiry);

const chosen = candidates[0];
let token = chosen?.token ?? (typeof raw.token === 'string' ? raw.token : '');
let claims = chosen?.claims ?? {};
if (!chosen && token) {
  try {
    claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    /* ignore */
  }
}

const text = (v) => (v === undefined || v === null ? '' : String(v).replace(/^"|"$/g, ''));

const instituteid =
  text(bestMatch(/instituteid$/i, 'session:')) ||
  text(claims.instituteid ?? claims.clientid ?? claims.client);
const enrollmentno =
  text(firstMatch(/enrollmentno|enrollment|enroll|rollno/i)) ||
  text(claims.enrollmentno ?? claims.sub);
const username =
  text(firstMatch(/username|useremail|email/i)) || enrollmentno;
const tokendate = text(firstMatch(/tokendate|token.?date|issued/i));

if (!token || !instituteid) {
  console.error(
    JSON.stringify(
      {
        error: 'missing session fields',
        hasToken: Boolean(token),
        hasInstituteId: Boolean(instituteid),
        storageKeys: [...new Set(flattened.map(([key]) => key.split('.').slice(0, 3).join('.')))],
        jwtClaimKeys: Object.keys(claims),
      },
      null,
      2
    )
  );
  process.exit(1);
}

const headers = {
  'content-type': 'application/json',
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  origin: 'https://webportal.jiit.ac.in:6011',
  referer: 'https://webportal.jiit.ac.in:6011/studentportal/',
  authorization: `Bearer ${token}`,
};

async function post(route, body) {
  const response = await fetch(API + route, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const bodyText = await response.text();
  let json = null;
  try {
    json = JSON.parse(bodyText);
  } catch {
    /* non-JSON */
  }
  return { status: response.status, bytes: bodyText.length, json };
}

const SAFE_ENUM = /^(Success|Error|Present|Absent|Yes|No|true|false)$/;

function describe(value) {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) {
    return { type: 'array', length: value.length, item: value.length ? describe(value[0]) : null };
  }
  if (typeof value === 'object') {
    const keys = {};
    for (const key of Object.keys(value)) keys[key] = describe(value[key]);
    return { type: 'object', keys };
  }
  if (typeof value === 'string') {
    if (SAFE_ENUM.test(value)) return { type: 'string', enum: value };
    return { type: 'string', length: value.length };
  }
  if (typeof value === 'number') return { type: 'number', value };
  if (typeof value === 'boolean') return { type: 'boolean', value };
  return typeof value;
}

function save(name, payload) {
  fs.writeFileSync(path.join(FIXTURES, name), JSON.stringify(payload, null, 2), 'utf8');
}

const schema = {};
const summary = { steps: [] };

const info = await post('/StudentClassAttendance/getstudentInforegistrationforattendence', {
  instituteid,
});
save('raw-info.json', info);
schema.info = describe(info.json);
summary.steps.push({ step: 'info', status: info.status, bytes: info.bytes });

const header = info.json?.response?.headerlist?.[0];
const sem = info.json?.response?.semlist?.[0];
if (!header || !sem) {
  console.error('info response did not contain headerlist/semlist');
  save('schema.json', schema);
  process.exit(1);
}

const detailBody = {
  instituteid,
  stynumber: header.stynumber,
  registrationid: sem.registrationid,
  registrationcode: sem.registrationcode,
};
const detail = await post('/StudentClassAttendance/getstudentattendancedetail', detailBody);
save('raw-detail.json', detail);
schema.detail = describe(detail.json);
summary.steps.push({ step: 'detail', status: detail.status, bytes: detail.bytes });

const subjects = detail.json?.response?.studentattendancelist ?? [];
summary.subjectCount = subjects.length;
summary.subjectKeys = subjects[0] ? Object.keys(subjects[0]) : [];

schema.percentage = {};
for (const [index, subject] of subjects.slice(0, 2).entries()) {
  const variants = {
    LT: [subject.Lsubjectcomponentid, subject.Tsubjectcomponentid].filter(Boolean),
    L: [subject.Lsubjectcomponentid].filter(Boolean),
    T: [subject.Tsubjectcomponentid].filter(Boolean),
  };
  if (subject.Psubjectcomponentid) variants.P = [subject.Psubjectcomponentid];

  for (const [label, ids] of Object.entries(variants)) {
    if (ids.length === 0) continue;
    const response = await post('/StudentClassAttendance/getstudentsubjectpersentage', {
      instituteid,
      subjectid: subject.subjectid,
      registrationid: sem.registrationid,
      cmpidkey: ids.map((id) => ({ subjectcomponentid: id })),
      subjectcode: subject.individualsubjectcode,
      registrationcode: sem.registrationcode,
    });
    const name = `raw-${index}-percentage-${label}.json`;
    save(name, response);
    schema.percentage[`${index}-${label}`] = describe(response.json);
    summary.steps.push({ step: `percentage-${index}-${label}`, status: response.status, bytes: response.bytes });
  }
}

save('schema.json', schema);
console.log(JSON.stringify(summary, null, 2));
console.log(`\nWrote sanitized schema to ${path.join(FIXTURES, 'schema.json')}`);
