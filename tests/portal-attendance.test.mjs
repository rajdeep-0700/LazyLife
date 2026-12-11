import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attendancePct,
  canMiss,
  countRecords,
  isBelowThreshold,
  mustAttend,
  parseSubject,
} from '../src/portal/attendance.ts';

const subject = {
  subjectid: '1',
  subjectcode: 'Physics-1',
  individualsubjectcode: '26PHY101',
};

const rec = (present, classtype = 'Regular') => ({ present, classtype });

test('counts Present records and treats the rest as absent', () => {
  assert.deepEqual(countRecords([rec('Present'), rec('Absent'), rec('Present'), {}]), {
    attended: 2,
    held: 4,
  });
});

test('L+T aggregate sums both components', () => {
  const parsed = parseSubject(subject, {
    L: Array.from({ length: 44 }, (_, i) => rec(i < 32 ? 'Present' : 'Absent')),
    T: Array.from({ length: 15 }, (_, i) => rec(i < 13 ? 'Present' : 'Absent')),
  });

  assert.equal(parsed.aggregateLabel, 'L+T');
  assert.deepEqual(parsed.aggregate, { attended: 45, held: 59 });
  assert.deepEqual(
    parsed.components.map((component) => component.component),
    ['L', 'T']
  );
});

test('pure practical subject uses P as the aggregate', () => {
  const parsed = parseSubject(subject, { P: [rec('Present'), rec('Absent')] });

  assert.equal(parsed.aggregateLabel, 'P');
  assert.deepEqual(parsed.aggregate, { attended: 1, held: 2 });
});

test('theory plus practical keeps theory as aggregate and P as a component', () => {
  const parsed = parseSubject(subject, {
    L: [rec('Present')],
    P: [rec('Absent'), rec('Present')],
  });

  assert.equal(parsed.aggregateLabel, 'L');
  assert.deepEqual(parsed.aggregate, { attended: 1, held: 1 });
  assert.deepEqual(
    parsed.components.map((component) => component.component),
    ['L', 'P']
  );
});

test('subject name falls back when the display code is missing', () => {
  const parsed = parseSubject({ individualsubjectcode: '26CS101' }, {});

  assert.equal(parsed.subjectKey, '26CS101');
  assert.equal(parsed.subjectName, '26CS101');
  assert.equal(parsed.aggregate, null);
  assert.deepEqual(parsed.components, []);
});

test('exactly 75 percent is not below the threshold', () => {
  assert.equal(isBelowThreshold({ attended: 3, held: 4 }, 0.75), false);
  assert.equal(isBelowThreshold({ attended: 2, held: 4 }, 0.75), true);
});

test('can-miss counts whole classes without dipping below 75 percent', () => {
  assert.equal(canMiss({ attended: 45, held: 59 }, 0.75), 1);
  assert.equal(canMiss({ attended: 44, held: 59 }, 0.75), 0);
  assert.equal(canMiss({ attended: 45, held: 60 }, 0.75), 0);
});

test('must-attend to recover from 32 of 44 is four classes', () => {
  assert.equal(mustAttend({ attended: 32, held: 44 }, 0.75), 4);
  assert.equal(mustAttend({ attended: 33, held: 44 }, 0.75), 0);
});

test('no held classes produce a null percentage and no counts', () => {
  assert.equal(attendancePct({ attended: 0, held: 0 }), null);
  assert.equal(isBelowThreshold({ attended: 0, held: 0 }, 0.75), false);
  assert.equal(canMiss({ attended: 0, held: 0 }, 0.75), 0);
  assert.equal(mustAttend({ attended: 0, held: 0 }, 0.75), 0);
});

test('extra and makeup classes count toward held and attended', () => {
  assert.deepEqual(
    countRecords([rec('Present', 'Extra'), rec('Absent', 'Makup'), rec('Present', 'Regular')]),
    { attended: 2, held: 3 }
  );
});
