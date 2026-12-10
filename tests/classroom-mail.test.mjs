import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isClassroomAssignmentMail,
  parseClassroomDueLine,
  parseClassroomMail,
} from '../src/worker/classroom-mail.ts';

const NEW_ASSIGNMENT = `Notification settings
<https://accounts.google.com/AccountChooser?continue=https://classroom.google.com/s?email%3D2608030002@mail.jiit.ac.in>
SDF-1 Lab(Monday 3-5 pm) B20(CL 05 )
<https://accounts.google.com/AccountChooser?continue=https://classroom.google.com/c/ODcxNTMxNzA0OTE4?email%3D2608030002@mail.jiit.ac.in>
New assignment

LABTEST1
Due Nov 23
See details
<https://accounts.google.com/AccountChooser?continue=https://classroom.google.com/c/ODcxNTMxNzA0OTE4/a/ODkxNTUxODg0OTAz/details?email%3D2608030002@mail.jiit.ac.in>
Posted on 3:09 PM, Nov 23 (IST) by neha CSE`;

const DUE_TOMORROW = `Notification settings
<https://accounts.google.com/AccountChooser?continue=https://classroom.google.com/s?email%3D2608030002@mail.jiit.ac.in>
SDF-1 Tutorial ODD26 B11, B20, H2
<https://accounts.google.com/AccountChooser?continue=https://classroom.google.com/c/Nzk4NDg5NTY4MTky?email%3D2608030002@mail.jiit.ac.in>
Due tomorrow

Tutorial 15 (B11)
Due Nov 27
View assignment
<https://accounts.google.com/AccountChooser?continue=https://classroom.google.com/c/Nzk4NDg5NTY4MTky/a/OTAwNDAwMTY5Mzc0/submissions/by-status/and-sort-last-name/all?email%3D2608030002@mail.jiit.ac.in>`;

function mail(overrides = {}) {
  return {
    from: '"neha CSE (Classroom)" <no-reply@classroom.google.com>',
    subject: 'New assignment: "LABTEST1"',
    text: NEW_ASSIGNMENT,
    emailDateMs: Date.UTC(2026, 10, 23, 9, 40),
    ...overrides,
  };
}

test('parses a new assignment notification', () => {
  assert.deepEqual(parseClassroomMail(mail()), {
    externalId: 'classroom:891551884903',
    courseId: '871531704918',
    courseName: 'SDF-1 Lab(Monday 3-5 pm) B20(CL 05 )',
    title: 'LABTEST1',
    dueAt: Date.UTC(2026, 10, 23, 18, 29),
    link: 'https://classroom.google.com/c/ODcxNTMxNzA0OTE4/a/ODkxNTUxODg0OTAz',
  });
});

test('parses a due-tomorrow reminder and keeps the same coursework id', () => {
  const parsed = parseClassroomMail(
    mail({
      subject: 'Due tomorrow: "Tutorial 15 (B11)"',
      text: DUE_TOMORROW,
      emailDateMs: Date.UTC(2026, 10, 26, 18, 35),
    })
  );

  assert.equal(parsed?.externalId, 'classroom:900400169374');
  assert.equal(parsed?.courseId, '798489568192');
  assert.equal(parsed?.courseName, 'SDF-1 Tutorial ODD26 B11, B20, H2');
  assert.equal(parsed?.title, 'Tutorial 15 (B11)');
  assert.equal(parsed?.dueAt, Date.UTC(2026, 10, 27, 18, 29));
});

test('an explicit due time is interpreted in IST', () => {
  const parsed = parseClassroomMail(
    mail({
      subject: 'New assignment: "Quiz 2"',
      text: `New assignment

Quiz 2
Due Dec 10, 8:00 AM
See details
<https://classroom.google.com/c/MQ/a/MQ>`,
      emailDateMs: Date.UTC(2026, 11, 9, 12, 0),
    })
  );

  assert.equal(parsed?.externalId, 'classroom:1');
  assert.equal(parsed?.dueAt, Date.UTC(2026, 11, 10, 2, 30));
});

test('a December notification for a January deadline uses the next year', () => {
  const parsed = parseClassroomMail(
    mail({
      subject: 'New assignment: "Quiz 3"',
      text: `New assignment

Quiz 3
Due Jan 5
See details
<https://classroom.google.com/c/MQ/a/Mg>`,
      emailDateMs: Date.UTC(2026, 11, 20, 12, 0),
    })
  );

  assert.equal(parsed?.dueAt, Date.UTC(2027, 0, 5, 18, 29));
});

test('an explicit year is respected', () => {
  assert.equal(
    parseClassroomDueLine('Due Nov 23, 2027', Date.UTC(2026, 10, 23, 9, 0)),
    Date.UTC(2027, 10, 23, 18, 29)
  );
});

test('a missing due date is stored as null', () => {
  const parsed = parseClassroomMail(
    mail({
      text: `New assignment

Undated work
See details
<https://classroom.google.com/c/MQ/a/MQ>`,
    })
  );

  assert.equal(parsed?.dueAt, null);
  assert.equal(parsed?.title, 'Undated work');
});

test('the subject supplies the title when the body has none', () => {
  const parsed = parseClassroomMail(
    mail({
      subject: 'New assignment: "Fallback title"',
      text: `New assignment

Due Nov 23
See details
<https://classroom.google.com/c/MQ/a/MQ>`,
    })
  );

  assert.equal(parsed?.title, 'Fallback title');
  assert.equal(parsed?.dueAt, Date.UTC(2026, 10, 23, 18, 29));
});

test('material and announcement notifications are not assignments', () => {
  assert.equal(
    isClassroomAssignmentMail(
      '"NISHA SHUKLA (Classroom)" <no-reply@classroom.google.com>',
      'New material: "Differential Equations"'
    ),
    false
  );
  assert.equal(
    parseClassroomMail(mail({ subject: 'New material: "Differential Equations"' })),
    null
  );
});

test('non-Classroom senders are ignored', () => {
  assert.equal(
    parseClassroomMail(mail({ from: 'Registrar <registrar@mail.jiit.ac.in>' })),
    null
  );
});

test('a malformed coursework id is rejected', () => {
  assert.equal(
    parseClassroomMail(
      mail({
        text: `New assignment

LABTEST1
Due Nov 23
<https://classroom.google.com/c/YWJj/a/MQ>`,
      })
    ),
    null
  );
});

test('classroom-noreply@google.com is a Classroom sender', () => {
  assert.equal(
    isClassroomAssignmentMail('classroom-noreply@google.com', 'Due tomorrow: "Quiz"'),
    true
  );
});

test('the classroom-noreply.google.com domain is also a Classroom sender', () => {
  assert.equal(
    isClassroomAssignmentMail(
      '"Teacher (Classroom)" <noreply@classroom-noreply.google.com>',
      'New assignment: "Quiz"'
    ),
    true
  );
});
