import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..', '..');
const envPath = path.join(ROOT, 'spikes', 'oauth', '.env');
const tokPath = path.join(ROOT, 'spikes', 'oauth', 'tokens.json');

function readEnv(p) {
  const out = {};
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
  }
  return out;
}
const env = readEnv(envPath);
const tokens = JSON.parse(fs.readFileSync(tokPath, 'utf8'));

const refresh = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    grant_type: 'refresh_token',
    refresh_token: tokens.refresh_token,
  }),
}).then((r) => r.json());
const access = refresh.access_token;
if (!access) {
  console.log('refresh failed:', JSON.stringify(refresh));
  process.exit(1);
}

async function gmail(q, max = 8) {
  const url = `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(q)}&maxResults=${max}`;
  const r = await fetch(url, { headers: { authorization: `Bearer ${access}` } });
  const j = await r.json();
  console.log(`\n=== q="${q}" -> ${(j.messages || []).length} of ~${j.resultSizeEstimate}`);
  for (const m of j.messages || []) {
    const d = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`,
      { headers: { authorization: `Bearer ${access}` } }
    ).then((x) => x.json());
    const h = Object.fromEntries((d.payload?.headers || []).map((x) => [x.name.toLowerCase(), x.value]));
    console.log(`- [${h.date}] ${h.from} | ${h.subject}`);
  }
}

await gmail('attendance', 10);
await gmail('examination OR exam OR "date sheet"', 10);
await gmail('registrar', 6);
