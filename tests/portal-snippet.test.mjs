import test from 'node:test';
import assert from 'node:assert/strict';

import { bookmarkletHref, portalSnippet } from '../src/portal/snippet.ts';

test('a bookmarklet href decodes back to the exact script', () => {
  const snippet = "alert('100% done #1');";
  const href = bookmarkletHref(snippet);

  assert.equal(href.startsWith('javascript:'), true);
  assert.equal(decodeURIComponent(href.slice('javascript:'.length)), snippet);
});

test('characters that would break the URL are encoded, not left raw', () => {
  const snippet = 'const n = part.length % 4; // # fragment';
  const href = bookmarkletHref(snippet);
  const payload = href.slice('javascript:'.length);

  assert.equal(payload.includes('#'), false, 'a raw # would turn the rest into a fragment');
  assert.equal(payload.includes('"'), false, 'the href is embedded in a double-quoted attribute');
  assert.equal(payload.includes(' '), false, 'raw spaces are not safe in a URL');
  assert.equal(decodeURIComponent(payload), snippet);
});

test('the real capture script survives the round trip', () => {
  const snippet = [
    '(async () => {',
    "  const match = value.match(/eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+/);",
    "  if (!/(^|\\.)jiit\\.ac\\.in$/.test(location.hostname)) return;",
    '})();',
  ].join('\n');

  const href = bookmarkletHref(snippet);
  assert.equal(decodeURIComponent(href.slice('javascript:'.length)), snippet);
});

// ---------- the capture script, executed against a stub portal ----------

const HOOK = 'https://lazylife.test/hook/portal/test-secret';

function storageOf(values) {
  const keys = Object.keys(values);
  return {
    length: keys.length,
    key: (index) => keys[index] ?? null,
    getItem: (key) => (key in values ? values[key] : null),
  };
}

const b64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const jwt = (exp) => `eyJhbGciOiJIUzI1NiJ9.${b64url({ exp })}.c2lnbmF0dXJl`;

async function runSnippet({ session = {}, local = {}, hostname = 'webportal.jiit.ac.in' } = {}) {
  const posts = [];
  const alerts = [];
  const body = `return ${portalSnippet(HOOK)}`;

  const run = new Function(
    'localStorage',
    'sessionStorage',
    'location',
    'alert',
    'fetch',
    'document',
    body
  );

  await run(
    storageOf(local),
    storageOf(session),
    { hostname },
    (message) => alerts.push(message),
    async (url, init) => {
      posts.push({ url, body: JSON.parse(init.body) });
      return { json: async () => ({ ok: true, subjects: 9 }) };
    },
    { createElement: () => ({ appendChild() {}, remove() {}, submit() {} }), body: { appendChild() {} } }
  );

  return { posts, alerts };
}

test('the newest token wins and is posted with the institute id', async () => {
  const now = Math.floor(Date.now() / 1000);
  const { posts, alerts } = await runSnippet({
    local: { Token: jwt(now - 60) },
    session: { Token: jwt(now + 3600), instituteid: '1' },
  });

  assert.match(alerts[0], /attendance saved \(9 subjects\)/);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, HOOK);
  assert.equal(posts[0].body.instituteid, '1');
  assert.equal(posts[0].body.token, jwt(now + 3600));
});

test('a JSON-quoted institute id is unwrapped', async () => {
  const now = Math.floor(Date.now() / 1000);
  const { posts } = await runSnippet({
    session: { Token: jwt(now + 3600), instituteid: '"12"' },
  });

  assert.equal(posts[0].body.instituteid, '12', 'the portal rejects a value with literal quotes');
});

test('an institute id buried in a JSON blob is still found', async () => {
  const now = Math.floor(Date.now() / 1000);
  const { posts, alerts } = await runSnippet({
    local: {
      Token: jwt(now + 3600),
      login: JSON.stringify({ instituteid: '77', username: 'someone' }),
    },
  });

  assert.match(alerts[0], /attendance saved/);
  assert.equal(posts[0].body.instituteid, '77');
});

test('running it off the portal tab does nothing but explain', async () => {
  const now = Math.floor(Date.now() / 1000);
  const { posts, alerts } = await runSnippet({
    hostname: 'lazylife.rajdeepchanda07.workers.dev',
    session: { Token: jwt(now + 3600), instituteid: '1' },
  });

  assert.equal(posts.length, 0);
  assert.match(alerts[0], /JIIT portal/);
});

test('with no token it says so instead of posting', async () => {
  const { posts, alerts } = await runSnippet({ session: { instituteid: '1' } });

  assert.equal(posts.length, 0);
  assert.match(alerts[0], /no portal token/i);
});

test('with no institute id it says so instead of posting', async () => {
  const now = Math.floor(Date.now() / 1000);
  const { posts, alerts } = await runSnippet({ session: { Token: jwt(now + 3600) } });

  assert.equal(posts.length, 0);
  assert.match(alerts[0], /institute id/i);
});
