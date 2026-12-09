import test from 'node:test';
import assert from 'node:assert/strict';
import { classroomDueAt } from '../src/worker/classroom-time.ts';

test('explicit due time is interpreted as UTC', () => {
  const due = classroomDueAt(
    { year: 2026, month: 12, day: 10 },
    { hours: 18, minutes: 29 }
  );
  assert.equal(due, Date.UTC(2026, 11, 10, 18, 29));
});

test('date-only coursework is due at 23:59 IST', () => {
  const due = classroomDueAt({ year: 2026, month: 12, day: 10 });
  assert.equal(due, Date.UTC(2026, 11, 10, 18, 29));
});

test('missing minutes default to zero', () => {
  const due = classroomDueAt(
    { year: 2026, month: 12, day: 10 },
    { hours: 11 }
  );
  assert.equal(due, Date.UTC(2026, 11, 10, 11, 0));
});

test('missing due date produces null', () => {
  assert.equal(classroomDueAt(null, { hours: 10, minutes: 0 }), null);
  assert.equal(classroomDueAt(undefined), null);
});
