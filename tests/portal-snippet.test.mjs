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

const SUBJECT = {
  subjectid: '1',
  subjectcode: 'Physics-1',
  individualsubjectcode: '26PHY101',
  Lsubjectcomponentid: '10',
};

const portalOk = (response) => ({
  status: 200,
  body: { status: { responseStatus: 'Success' }, response },
});

const records = (present, absent) => [
  ...Array.from({ length: present }, () => ({ present: 'Present', classtype: 'Regular' })),
  ...Array.from({ length: absent }, () => ({ present: 'Absent', classtype: 'Regular' })),
];

/**
 * Run the generated snippet with a stub portal.
 *
 * `calls` records every request in order; the hook post is separated so tests
 * can assert what actually leaves the browser.
 */
async function runSnippet({
  session = {},
  local = {},
  hostname = 'webportal.jiit.ac.in',
  subjects = [SUBJECT],
  percentageFor = () =>
    portalOk({ studentAttdsummarylist: records(1, 0) }).body,
} = {}) {
  const calls = [];
  const alerts = [];
  let hookBody = null;

  const respond = async (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null;
    if (url === HOOK) {
      hookBody = body;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, subjects: 9 }),
        json: async () => ({ ok: true, subjects: 9 }),
      };
    }

    calls.push({ url, body, headers: (init && init.headers) || {} });

    let json;
    if (url.endsWith('/getstudentInforegistrationforattendence')) {
      json = portalOk({
        headerlist: [{ stynumber: 1 }],
        semlist: [{ registrationid: 'REG1', registrationcode: '2026ODDSEM' }],
      }).body;
    } else if (url.endsWith('/getstudentattendancedetail')) {
      json = portalOk({ studentattendancelist: subjects }).body;
    } else {
      json = percentageFor(body);
    }

    return {
      ok: json.status.responseStatus === 'Success',
      status: 200,
      text: async () => JSON.stringify(json),
      json: async () => json,
    };
  };

  const run = new Function(
    'localStorage',
    'sessionStorage',
    'location',
    'alert',
    'fetch',
    'document',
    `return ${portalSnippet(HOOK)}`
  );

  await run(
    storageOf(local),
    storageOf(session),
    { hostname },
    (message) => alerts.push(message),
    respond,
    { createElement: () => ({ appendChild() {}, remove() {}, submit() {} }), body: { appendChild() {} } }
  );

  return { calls, alerts, hookBody };
}

test('the newest token is used in the tab and only attendance leaves it', async () => {
  const now = Math.floor(Date.now() / 1000);
  const newest = jwt(now + 3600);
  const { calls, alerts, hookBody } = await runSnippet({
    local: { Token: jwt(now - 60) },
    session: { Token: newest, instituteid: '1' },
  });

  assert.match(alerts[0], /attendance saved \(9 subjects\)/);

  // Every portal call is made from the tab, authenticated with the fresh token.
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(call.headers.authorization, `Bearer ${newest}`);
    assert.equal(call.body.instituteid, '1');
  }

  // The hook receives raw responses, never a token or an institute id.
  assert.deepEqual(Object.keys(hookBody).sort(), ['detail', 'info', 'percentages']);
  assert.equal(hookBody.info.status.responseStatus, 'Success');
  assert.equal(hookBody.detail.response.studentattendancelist[0].subjectid, '1');
  assert.ok(hookBody.percentages['1|10'], 'percentage keyed by subject and component');
  assert.equal(JSON.stringify(hookBody).includes(newest), false);
  assert.equal(JSON.stringify(hookBody).includes('instituteid'), false);
});

test('a JSON-quoted institute id is unwrapped', async () => {
  const now = Math.floor(Date.now() / 1000);
  const { calls } = await runSnippet({
    session: { Token: jwt(now + 3600), instituteid: '"12"' },
  });

  assert.equal(calls[0].body.instituteid, '12', 'the portal rejects a value with literal quotes');
});

test('an institute id buried in a JSON blob is still found', async () => {
  const now = Math.floor(Date.now() / 1000);
  const { calls, alerts } = await runSnippet({
    local: {
      Token: jwt(now + 3600),
      login: JSON.stringify({ instituteid: '77', username: 'someone' }),
    },
  });

  assert.match(alerts[0], /attendance saved/);
  assert.equal(calls[0].body.instituteid, '77');
});

test('subjects that share a component id keep separate responses', async () => {
  const now = Math.floor(Date.now() / 1000);
  const second = {
    ...SUBJECT,
    subjectid: '2',
    subjectcode: 'Maths-1',
    individualsubjectcode: '26MA101',
  };

  const { hookBody } = await runSnippet({
    session: { Token: jwt(now + 3600), instituteid: '1' },
    subjects: [SUBJECT, second],
    percentageFor: (body) =>
      portalOk({
        studentAttdsummarylist: body.subjectid === '1' ? records(7, 3) : records(2, 0),
      }).body,
  });

  assert.ok(hookBody.percentages['1|10'], 'first subject');
  assert.ok(hookBody.percentages['2|10'], 'second subject with the same component id');
  assert.equal(hookBody.percentages['1|10'].response.studentAttdsummarylist.length, 10);
  assert.equal(hookBody.percentages['2|10'].response.studentAttdsummarylist.length, 2);
});

test('a portal rejection names the step and the portal error', async () => {
  const now = Math.floor(Date.now() / 1000);
  const { alerts, hookBody } = await runSnippet({
    session: { Token: jwt(now + 3600), instituteid: '1' },
    percentageFor: () => ({
      status: { responseStatus: 'Failure', errors: ['Institute is not valid'] },
      response: null,
    }),
  });

  assert.match(alerts[0], /getstudentsubjectpersentage/);
  assert.match(alerts[0], /Institute is not valid/);
  assert.equal(hookBody, null);
});

test('an expired token is refused before any portal call', async () => {
  const now = Math.floor(Date.now() / 1000);
  const { calls, hookBody, alerts } = await runSnippet({
    session: { Token: jwt(now - 60), instituteid: '1' },
  });

  assert.equal(calls.length, 0);
  assert.equal(hookBody, null);
  assert.match(alerts[0], /expired/i);
});

test('running it off the portal tab does nothing but explain', async () => {
  const now = Math.floor(Date.now() / 1000);
  const { calls, hookBody, alerts } = await runSnippet({
    hostname: 'lazylife.rajdeepchanda07.workers.dev',
    session: { Token: jwt(now + 3600), instituteid: '1' },
  });

  assert.equal(calls.length, 0);
  assert.equal(hookBody, null);
  assert.match(alerts[0], /JIIT portal/);
});

test('with no token it says so instead of posting', async () => {
  const { calls, hookBody, alerts } = await runSnippet({ session: { instituteid: '1' } });

  assert.equal(calls.length, 0);
  assert.equal(hookBody, null);
  assert.match(alerts[0], /no portal token/i);
});

test('with no institute id it says so instead of posting', async () => {
  const now = Math.floor(Date.now() / 1000);
  const { calls, hookBody, alerts } = await runSnippet({ session: { Token: jwt(now + 3600) } });

  assert.equal(calls.length, 0);
  assert.equal(hookBody, null);
  assert.match(alerts[0], /institute id/i);
});
