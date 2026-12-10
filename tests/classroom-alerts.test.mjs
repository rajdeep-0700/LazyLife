import test from 'node:test';
import assert from 'node:assert/strict';
import { classroomAlertFor, highStakesKeyword } from '../src/worker/classroom-alerts.ts';

const now = Date.UTC(2026, 11, 9, 12, 0);
const hour = 60 * 60 * 1000;

function work(overrides = {}) {
  return {
    externalId: 'classroom:1',
    title: 'Quiz 2',
    state: 'NEW',
    dueAt: null,
    ...overrides,
  };
}

function options(overrides = {}) {
  return { now, firstRun: false, known: false, ...overrides };
}

test('due within 48 hours wins over the new-item rule', () => {
  const alert = classroomAlertFor(work({ dueAt: now + 30 * hour }), options());
  assert.deepEqual(alert, {
    dedupe: 'assignment:classroom:1:due48',
    title: 'Due in 48h - Quiz 2',
    dueSoon: true,
  });
});

test('due at exactly 48 hours still alerts', () => {
  const alert = classroomAlertFor(work({ dueAt: now + 48 * hour }), options());
  assert.equal(alert?.dedupe, 'assignment:classroom:1:due48');
});

test('submitted work never alerts', () => {
  assert.equal(
    classroomAlertFor(
      work({ dueAt: now + 2 * hour, state: 'TURNED_IN' }),
      options()
    ),
    null
  );
  assert.equal(
    classroomAlertFor(work({ dueAt: now + 2 * hour, state: 'RETURNED' }), options()),
    null
  );
});

test('first successful sync backfills without calling everything new', () => {
  assert.equal(
    classroomAlertFor(work({ title: 'Important viva' }), options({ firstRun: true })),
    null
  );
});

test('new high-stakes coursework alerts after the first sync', () => {
  const alert = classroomAlertFor(work({ title: 'Important viva' }), options());
  assert.deepEqual(alert, {
    dedupe: 'assignment:classroom:1:new',
    title: 'New important - Important viva',
    dueSoon: false,
  });
});

test('already-known coursework does not alert again', () => {
  assert.equal(classroomAlertFor(work(), options({ known: true })), null);
});

test('past due dates do not produce a new alert', () => {
  assert.equal(classroomAlertFor(work({ dueAt: now - hour }), options()), null);
});

test('a new item due beyond 48 hours still alerts as new', () => {
  const alert = classroomAlertFor(work({ dueAt: now + 72 * hour }), options());
  assert.equal(alert?.dedupe, 'assignment:classroom:1:new');
});

test('unknown submission state is disclosed in the deadline alert', () => {
  const alert = classroomAlertFor(
    work({ state: null, dueAt: now + 3 * hour }),
    options({ known: true })
  );
  assert.deepEqual(alert, {
    dedupe: 'assignment:classroom:1:due48',
    title: 'Due in 48h - Quiz 2 (submission not tracked)',
    dueSoon: true,
  });
});

test('titles collapse whitespace before sending', () => {
  const alert = classroomAlertFor(
    work({ title: 'Unit   test\n tomorrow', dueAt: now + 3 * hour }),
    options()
  );
  assert.equal(alert?.title, 'Due in 48h - Unit test tomorrow');
});

test('high-stakes keyword respects word boundaries', () => {
  assert.equal(highStakesKeyword('Midterm Test'), 'test');
  assert.equal(highStakesKeyword('Contest entry'), null);
  assert.equal(highStakesKeyword('VIVA prep'), 'viva');
  assert.equal(highStakesKeyword('Weekly assignment'), null);
});
