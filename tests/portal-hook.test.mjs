import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidPortalPayload,
  runPortalHook,
  readAttendanceSummary,
  runAttendanceStaleNudge,
  parseThresholdPercent,
} from '../src/worker/portal.ts';

const now = Date.UTC(2026, 11, 10, 12, 0);

const success = (response) => ({
  status: 200,
  json: { status: { responseStatus: 'Success' }, response },
});

const records = (present, absent) => [
  ...Array.from({ length: present }, () => ({ present: 'Present', classtype: 'Regular' })),
  ...Array.from({ length: absent }, () => ({ present: 'Absent', classtype: 'Regular' })),
];

/** What the portal tab posts: raw successful responses, keyed by component id. */
const infoJson = success({
  headerlist: [{ stynumber: 1 }],
  semlist: [{ registrationid: 'REG1', registrationcode: '2026ODDSEM' }],
}).json;

const detailJson = (subjects) => success({ studentattendancelist: subjects }).json;
const percentageJson = (present, absent) =>
  success({ studentAttdsummarylist: records(present, absent) }).json;

/** A payload as posted by the bookmarklet, used where `post` is overridden. */
const bundle = {
  info: infoJson,
  detail: detailJson([]),
  percentages: { '1|10': percentageJson(7, 3) },
};

/**
 * In-memory stand-in for D1 that supports exactly the statements the hook
 * uses, including dedupe on `alerts.dedupe_key`.
 */
function makeDb({ prior = [], snapshot = null, portalLastSuccess = null } = {}) {
  const log = [];
  const seenAlerts = new Set();

  function exec(state) {
    const sql = state.sql.replace(/\s+/g, ' ').trim();
    log.push({ sql, binds: state.binds });

    if (/^SELECT value FROM settings/i.test(sql)) return { first: { value: '0.75' } };
    if (/^SELECT semester, MAX\(captured_at\)/i.test(sql)) {
      if (!snapshot) return { all: { results: [] } };
      return {
        all: { results: [{ semester: '2026ODDSEM', captured_at: 1796800000000 }] },
      };
    }
    if (/^SELECT MAX\(captured_at\)/i.test(sql)) {
      return { first: { captured_at: snapshot ? 1796800000000 : null } };
    }
    if (/^SELECT subject_code/i.test(sql)) return { all: { results: snapshot ?? prior } };
    if (/^SELECT consecutive_failures/i.test(sql)) return { first: null };
    if (/^SELECT last_success_at FROM sync_state/i.test(sql)) {
      return { first: { last_success_at: portalLastSuccess } };
    }
    if (/^INSERT OR IGNORE INTO alerts/i.test(sql)) {
      const dedupe = String(state.binds[1]);
      if (seenAlerts.has(dedupe)) return { run: { meta: { changes: 0 } } };
      seenAlerts.add(dedupe);
      return { run: { meta: { changes: 1 } } };
    }
    return { run: { meta: { changes: 1 } } };
  }

  const db = {
    log,
    prepare(sql) {
      const state = { sql, binds: [] };
      const statement = {
        __state: state,
        bind(...binds) {
          state.binds = binds;
          return statement;
        },
        async first() {
          return exec(state).first ?? null;
        },
        async all() {
          return exec(state).all ?? { results: [] };
        },
        async run() {
          return exec(state).run ?? { meta: { changes: 1 } };
        },
      };
      return statement;
    },
    async batch(statements) {
      return statements.map(
        (statement) => exec(statement.__state).run ?? { meta: { changes: 1 } }
      );
    },
  };

  return db;
}

function portalPost(subjects) {
  return async (route, body) => {
    if (route.endsWith('/getstudentInforegistrationforattendence')) {
      return success({
        headerlist: [{ stynumber: 1 }],
        semlist: [{ registrationid: 'REG1', registrationcode: '2026ODDSEM' }],
      });
    }
    if (route.endsWith('/getstudentattendancedetail')) {
      return success({ studentattendancelist: subjects });
    }
    if (route.endsWith('/getstudentsubjectpersentage')) {
      const id = body.cmpidkey[0].subjectcomponentid;
      if (id === '10') return success({ studentAttdsummarylist: records(7, 3) });
      return success({ studentAttdsummarylist: records(2, 0) });
    }
    throw new Error(`unexpected route ${route}`);
  };
}

const physicsSubject = {
  subjectid: '1',
  subjectcode: 'Physics-1',
  individualsubjectcode: '26PHY101',
  Lsubjectcomponentid: '10',
};

test('a first snapshot is stored without paging the user', async () => {
  const db = makeDb();
  const result = await runPortalHook(
    { DB: db },
    bundle,
    now,
    { post: portalPost([physicsSubject]) }
  );

  assert.equal(result.status, 'ok');
  assert.equal(result.subjects, 1);
  assert.equal(result.alerts, 0);

  const inserted = db.log.filter((entry) => /^INSERT INTO attendance/i.test(entry.sql));
  assert.equal(inserted.length, 1);
  assert.deepEqual(inserted[0].binds.slice(1, 6), ['26PHY101', 'Physics-1', 'L', 7, 10]);
  assert.equal(inserted[0].binds[6], 0.7);
  assert.equal(inserted[0].binds[7], now);
});

/** Pretend ntfy accepts everything so alert delivery can be asserted. */
function stubNtfy() {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response('ok', { status: 200 });
  return () => {
    globalThis.fetch = original;
  };
}

test('crossing below the threshold raises one alert, then never again', async () => {
  const restore = stubNtfy();
  try {
    const prior = [{ subject_code: '26PHY101', component: 'L', attended: 4, held: 5 }];
    const db = makeDb({ prior });

    const first = await runPortalHook(
      { DB: db, NTFY_TOPIC: 'test' },
      bundle,
      now,
      { post: portalPost([physicsSubject]) }
    );
    assert.equal(first.alerts, 1);

    const alertInsert = db.log.find((entry) => /^INSERT OR IGNORE INTO alerts/i.test(entry.sql));
    assert.ok(alertInsert, 'alert row inserted');
    assert.equal(alertInsert.binds[1], 'attendance:26PHY101:cross:2026ODDSEM');
    assert.match(alertInsert.binds[2], /^Attendance below 75% - Physics-1$/);

    // A second sync sees the subject still below; the dedupe key blocks a repeat.
    const secondDb = makeDb({ prior });
    await runPortalHook(
      { DB: secondDb, NTFY_TOPIC: 'test' },
      bundle,
      now,
      { post: portalPost([physicsSubject]) }
    );
    const repeat = await runPortalHook(
      { DB: secondDb, NTFY_TOPIC: 'test' },
      bundle,
      now + 1,
      { post: portalPost([physicsSubject]) }
    );
    assert.equal(repeat.alerts, 0);
  } finally {
    restore();
  }
});

test('already below on the previous snapshot is not a fresh crossing', async () => {
  const prior = [{ subject_code: '26PHY101', component: 'L', attended: 3, held: 5 }];
  const db = makeDb({ prior });

  const result = await runPortalHook(
    { DB: db },
    bundle,
    now,
    { post: portalPost([physicsSubject]) }
  );
  assert.equal(result.alerts, 0);
});

test('a failed detail call writes no attendance rows', async () => {
  const db = makeDb();
  const post = async (route) => {
    if (route.endsWith('/getstudentInforegistrationforattendence')) {
      return success({
        headerlist: [{ stynumber: 1 }],
        semlist: [{ registrationid: 'REG1', registrationcode: '2026ODDSEM' }],
      });
    }
    return {
      status: 200,
      json: {
        status: { responseStatus: 'Failure', errors: ['Inavlid Input Supplied (@BODY)'] },
        response: {},
      },
    };
  };

  const result = await runPortalHook({ DB: db }, bundle, now, { post });

  assert.equal(result.status, 'failed');
  assert.equal(
    db.log.filter((entry) => /^INSERT INTO attendance/i.test(entry.sql)).length,
    0
  );
});

test('an expired session is recorded as expired and stores nothing', async () => {
  const db = makeDb();
  const post = async () => ({ status: 401, json: null });

  const result = await runPortalHook({ DB: db }, bundle, now, { post });

  assert.equal(result.status, 'expired');
  assert.equal(db.log.filter((entry) => /^INSERT INTO attendance/i.test(entry.sql)).length, 0);

  const sync = db.log.find((entry) => /^INSERT INTO sync_state/i.test(entry.sql));
  assert.ok(sync);
  assert.equal(sync.binds[2], 'expired');
});

test('a bundle from the portal tab is parsed without touching the network', async () => {
  const db = makeDb();
  const result = await runPortalHook(
    { DB: db },
    {
      info: infoJson,
      detail: detailJson([physicsSubject]),
      percentages: { '1|10': percentageJson(7, 3) },
    },
    now
  );

  assert.equal(result.status, 'ok');
  assert.equal(result.subjects, 1);

  const inserted = db.log.filter((entry) => /^INSERT INTO attendance/i.test(entry.sql));
  assert.equal(inserted.length, 1);
  assert.deepEqual(inserted[0].binds.slice(1, 6), ['26PHY101', 'Physics-1', 'L', 7, 10]);
});

test('two subjects sharing a component id keep their own counts', async () => {
  const db = makeDb();
  const second = {
    ...physicsSubject,
    subjectid: '2',
    subjectcode: 'Maths-1',
    individualsubjectcode: '26MA101',
  };

  const result = await runPortalHook(
    { DB: db },
    {
      info: infoJson,
      detail: detailJson([physicsSubject, second]),
      percentages: { '1|10': percentageJson(7, 3), '2|10': percentageJson(3, 1) },
    },
    now
  );

  assert.equal(result.subjects, 2);

  const rows = db.log.filter((entry) => /^INSERT INTO attendance/i.test(entry.sql));
  const byCode = new Map(rows.map((row) => [row.binds[1], row.binds]));
  assert.deepEqual([byCode.get('26PHY101')[4], byCode.get('26PHY101')[5]], [7, 10]);
  assert.deepEqual([byCode.get('26MA101')[4], byCode.get('26MA101')[5]], [3, 4]);
});

test('a bundle missing a component response fails without writing rows', async () => {
  const db = makeDb();
  const result = await runPortalHook(
    { DB: db },
    { info: infoJson, detail: detailJson([physicsSubject]), percentages: { '1|99': percentageJson(1, 0) } },
    now
  );

  assert.equal(result.status, 'failed');
  assert.match(result.error, /component 10/);
  assert.equal(db.log.filter((entry) => /^INSERT INTO attendance/i.test(entry.sql)).length, 0);
});

test('a bundle keyed without subject ids is called out as an old bookmark', async () => {
  const db = makeDb();
  const result = await runPortalHook(
    { DB: db },
    {
      info: infoJson,
      detail: detailJson([physicsSubject]),
      percentages: { '10': percentageJson(7, 3) },
    },
    now
  );

  assert.equal(result.status, 'failed');
  assert.match(result.error, /out of date/);
  assert.equal(db.log.filter((entry) => /^INSERT INTO attendance/i.test(entry.sql)).length, 0);
});

test('payload validation requires all three captured parts', () => {
  assert.equal(isValidPortalPayload(bundle), true);
  assert.equal(isValidPortalPayload({ info: infoJson, detail: detailJson([]) }), false);
  assert.equal(
    isValidPortalPayload({ info: infoJson, detail: detailJson([]), percentages: {} }),
    true,
    'an empty capture is parsed so the hook can report why nothing was saved'
  );
  assert.equal(isValidPortalPayload({ info: infoJson, detail: null, percentages: { a: {} } }), false);
  assert.equal(isValidPortalPayload({ info: infoJson, detail: detailJson([]), percentages: { a: 1 } }), false);
  const tooMany = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [String(i), {}]));
  assert.equal(isValidPortalPayload({ info: infoJson, detail: detailJson([]), percentages: tooMany }), false);
});

test('a low component is flagged even when the aggregate clears 75 percent', async () => {
  const snapshot = [
    { subject_code: '26PHY101', subject_name: 'Physics-1', component: 'L', attended: 32, held: 44 },
    { subject_code: '26PHY101', subject_name: 'Physics-1', component: 'T', attended: 13, held: 15 },
    { subject_code: '26CS101', subject_name: 'Programming', component: 'P', attended: 15, held: 17 },
  ];
  const summary = await readAttendanceSummary({ DB: makeDb({ snapshot }) });

  assert.equal(summary.capturedAt, 1796800000000);

  const physics = summary.subjects.find((subject) => subject.code === '26PHY101');
  assert.ok(physics.pct > 0.75, 'aggregate is above the threshold');
  assert.equal(physics.below, true, 'but the lecture component is not');
  assert.deepEqual(physics.weak.map((weak) => weak.component), ['L']);
  assert.equal(physics.weak[0].mustAttend, 4);

  const lab = summary.subjects.find((subject) => subject.code === '26CS101');
  assert.equal(lab.below, false);
  assert.deepEqual(lab.weak, []);
});

test('no snapshot yields an empty summary', async () => {
  const summary = await readAttendanceSummary({ DB: makeDb() });
  assert.equal(summary.capturedAt, null);
  assert.equal(summary.semester, null);
  assert.deepEqual(summary.semesters, []);
  assert.deepEqual(summary.subjects, []);
});

test('the attendance screen can switch between stored semesters', async () => {
  const springAt = 1796900000000;
  const autumnAt = 1796800000000;
  const rows = {
    '2027EVENSEM': [
      { subject_code: '27PHY101', subject_name: 'Physics-2', component: 'L', attended: 9, held: 10 },
    ],
    '2026ODDSEM': [
      { subject_code: '26PHY101', subject_name: 'Physics-1', component: 'L', attended: 7, held: 10 },
    ],
  };

  const db = {
    prepare(sql) {
      const state = { sql: sql.replace(/\s+/g, ' ').trim(), binds: [] };
      const statement = {
        bind(...binds) {
          state.binds = binds;
          return statement;
        },
        async first() {
          return /^SELECT value FROM settings/i.test(state.sql) ? { value: '0.75' } : null;
        },
        async all() {
          if (/^SELECT semester, MAX\(captured_at\)/i.test(state.sql)) {
            return {
              results: [
                { semester: '2027EVENSEM', captured_at: springAt },
                { semester: '2026ODDSEM', captured_at: autumnAt },
              ],
            };
          }
          if (/^SELECT subject_code/i.test(state.sql)) {
            return { results: rows[state.binds[0]] ?? [] };
          }
          return { results: [] };
        },
        async run() {
          return { meta: { changes: 1 } };
        },
      };
      return statement;
    },
    async batch(items) {
      return items.map(() => ({ meta: { changes: 1 } }));
    },
  };

  const latest = await readAttendanceSummary({ DB: db });
  assert.equal(latest.semester, '2027EVENSEM', 'defaults to the newest capture');
  assert.equal(latest.subjects[0].code, '27PHY101');
  assert.deepEqual(
    latest.semesters.map((semester) => semester.code),
    ['2027EVENSEM', '2026ODDSEM']
  );

  const autumn = await readAttendanceSummary({ DB: db }, '2026ODDSEM');
  assert.equal(autumn.semester, '2026ODDSEM');
  assert.equal(autumn.capturedAt, autumnAt);
  assert.equal(autumn.subjects[0].code, '26PHY101');

  const missing = await readAttendanceSummary({ DB: db }, '2000ODDSEM');
  assert.equal(missing.semester, '2027EVENSEM', 'an unknown code falls back to the newest');
});

test('a week-old snapshot nudges once, not every day', async () => {
  const restore = stubNtfy();
  try {
    const lastSuccess = now - 8 * 24 * 60 * 60 * 1000;
    const db = makeDb({ portalLastSuccess: lastSuccess });

    const first = await runAttendanceStaleNudge({ DB: db, NTFY_TOPIC: 'test' }, now);
    assert.equal(first, 1);

    const repeat = await runAttendanceStaleNudge(
      { DB: db, NTFY_TOPIC: 'test' },
      now + 60 * 60 * 1000
    );
    assert.equal(repeat, 0, 'same week bucket is deduped');

    const alert = db.log.find((entry) => /^INSERT OR IGNORE INTO alerts/i.test(entry.sql));
    assert.match(alert.binds[1], /^attendance:stale:\d+$/);
    assert.match(alert.binds[2], /^Portal attendance is a week old/);
  } finally {
    restore();
  }
});

test('a recent snapshot does not nudge', async () => {
  const db = makeDb({ portalLastSuccess: now - 2 * 24 * 60 * 60 * 1000 });
  const nudges = await runAttendanceStaleNudge({ DB: db }, now);
  assert.equal(nudges, 0);
  assert.equal(
    db.log.filter((entry) => /^INSERT OR IGNORE INTO alerts/i.test(entry.sql)).length,
    0
  );
});

test('the attendance target accepts 50 to 100 and rejects nonsense', () => {
  assert.equal(parseThresholdPercent(75), 0.75);
  assert.equal(parseThresholdPercent(85), 0.85);
  assert.equal(parseThresholdPercent('92'), 0.92);
  assert.equal(parseThresholdPercent(100), 1);
  assert.equal(parseThresholdPercent(50), 0.5);

  assert.equal(parseThresholdPercent(49), null);
  assert.equal(parseThresholdPercent(101), null);
  assert.equal(parseThresholdPercent(Number.NaN), null);
  assert.equal(parseThresholdPercent(null), null);
  assert.equal(parseThresholdPercent(undefined), null);
  assert.equal(parseThresholdPercent('eighty'), null);
});
