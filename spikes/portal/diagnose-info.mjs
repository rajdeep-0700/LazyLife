// Try each candidate identifier from storage against the info endpoint and
// report which KEY PATH works. Values are never printed.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const SESSION_PATH = process.argv[2] ?? path.join(DIR, 'session.json');
const API = 'https://webportal.jiit.ac.in:6011/StudentPortalAPI';
const jwtPattern = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/;

const raw = JSON.parse(fs.readFileSync(SESSION_PATH, 'utf8'));
const dump = raw.dump && typeof raw.dump === 'object' ? raw.dump : raw;

function flatten(value, out, trail = '') {
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) flatten(child, out, `${trail}${key}.`);
    return out;
  }
  out.push([trail.slice(0, -1), value]);
  return out;
}

const leaves = [];
for (const [key, value] of Object.entries(dump)) {
  let parsed = value;
  if (typeof value === 'string' && /^[[{]/.test(value.trim())) {
    try {
      parsed = JSON.parse(value);
    } catch {
      /* keep */
    }
  }
  flatten(parsed, leaves, `${key}.`);
}

const candidates = [];
for (const [keyPath, value] of leaves) {
  if (!/instituteid$|clientid$|clientidforlink$|enrollmentno$|username$/i.test(keyPath)) continue;
  if (value === null || value === undefined || String(value).length === 0) continue;
  candidates.push({ keyPath, value: String(value) });
}

const tokenEntry = leaves
  .map(([keyPath, value]) => {
    const match = String(value ?? '').match(jwtPattern);
    if (!match) return null;
    let claims = {};
    try {
      claims = JSON.parse(Buffer.from(match[0].split('.')[1], 'base64url').toString('utf8'));
    } catch {
      /* ignore */
    }
    return { keyPath, token: match[0], claims, expiry: Number(claims.exp) || 0 };
  })
  .filter(Boolean)
  .sort((a, b) => b.expiry - a.expiry);

const chosen = tokenEntry[0];
if (!chosen) {
  console.error('no token');
  process.exit(1);
}

const headers = {
  'content-type': 'application/json',
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  origin: 'https://webportal.jiit.ac.in:6011',
  referer: 'https://webportal.jiit.ac.in:6011/studentportal/',
  authorization: `Bearer ${chosen.token}`,
};

async function tryBody(label, body) {
  const response = await fetch(
    `${API}/StudentClassAttendance/getstudentInforegistrationforattendence`,
    { method: 'POST', headers, body: JSON.stringify(body) }
  );
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* ignore */
  }
  const responseStatus = json?.status?.responseStatus ?? null;
  const error = Array.isArray(json?.status?.errors) ? json.status.errors[0] : null;
  console.log(JSON.stringify({ try: label, http: response.status, responseStatus, error }));
}

for (const candidate of candidates) {
  await tryBody(`${candidate.keyPath} as instituteid`, { instituteid: candidate.value });
}

// Also try the token subject as instituteid, and the clientid variants.
if (chosen.claims.sub) {
  await tryBody('token sub as instituteid', { instituteid: chosen.claims.sub });
}
const clientId = candidates.find((c) => /clientid$/i.test(c.keyPath));
if (clientId) {
  await tryBody(`${clientId.keyPath} as clientid`, { clientid: clientId.value });
}
