// Diagnose which storage entry holds the portal JWT. Prints only safe metadata:
// key paths, JWT claim names, issuer/audience, issued/expiry times. No values.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const SESSION_PATH = process.argv[2] ?? path.join(DIR, 'session.json');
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

const time = (seconds) => (seconds ? new Date(seconds * 1000).toISOString() : '-');
const clip = (value) => (typeof value === 'string' ? value.slice(0, 60) : value);

const tokens = [];
for (const [keyPath, value] of leaves) {
  const match = String(value ?? '').match(jwtPattern);
  if (!match) continue;
  let claims = {};
  try {
    claims = JSON.parse(Buffer.from(match[0].split('.')[1], 'base64url').toString('utf8'));
  } catch {
    /* ignore */
  }
  tokens.push({
    keyPath,
    claimKeys: Object.keys(claims),
    iss: clip(claims.iss),
    aud: clip(claims.aud),
    iat: time(claims.iat),
    exp: time(claims.exp),
    subLength: typeof claims.sub === 'string' ? claims.sub.length : undefined,
    hasInstituteClaim: Boolean(claims.instituteid ?? claims.clientid),
  });
}

const fieldKeys = leaves
  .filter(([keyPath]) => /institute|enroll|roll|username|useremail|tokendate|token.?date|clientid/i.test(keyPath))
  .map(([keyPath, value]) => ({
    keyPath,
    valueType: typeof value,
    length: typeof value === 'string' ? value.length : undefined,
  }));

console.log(JSON.stringify({ tokenCount: tokens.length, tokens, fieldKeys }, null, 2));
