import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchAttendance, pickSemester, PortalError } from '../src/portal/client.ts';

const success = (response) => ({
  status: 200,
  json: { status: { responseStatus: 'Success' }, response },
});

const info = success({
  headerlist: [{ stynumber: 1 }],
  semlist: [{ registrationid: 'REG1', registrationcode: '2026ODDSEM' }],
});

const records = (presentCount, absentCount) => [
  ...Array.from({ length: presentCount }, () => ({ present: 'Present', classtype: 'Regular' })),
  ...Array.from({ length: absentCount }, () => ({ present: 'Absent', classtype: 'Regular' })),
];

function fakePost(handlers) {
  const calls = [];
  const post = async (route, body) => {
    calls.push({ route, body });
    const handler = handlers[route];
    if (!handler) throw new Error(`unexpected route ${route}`);
    return handler(body, calls.filter((call) => call.route === route).length);
  };
  return { post, calls };
}

test('the semester with the latest registration date wins', () => {
  const picked = pickSemester([
    {
      registrationid: 'OLD',
      registrationcode: '2026ODDSEM',
      registrationdatefrom: 1782844200000,
    },
    {
      registrationid: 'NEW',
      registrationcode: '2027EVENSEM',
      registrationdatefrom: 1800000000000,
    },
  ]);
  assert.equal(picked.registrationid, 'NEW');

  const noDates = pickSemester([{ registrationid: 'A' }, { registrationid: 'B' }]);
  assert.equal(noDates.registrationid, 'A', 'falls back to the first entry');
  assert.equal(pickSemester([]), null);
  assert.equal(pickSemester(null), null);
});

test('attendance is fetched for the newest semester, not the first listed', async () => {
  const semlist = [
    {
      registrationid: 'OLD',
      registrationcode: '2026ODDSEM',
      registrationdatefrom: 1782844200000,
    },
    {
      registrationid: 'NEW',
      registrationcode: '2027EVENSEM',
      registrationdatefrom: 1800000000000,
    },
  ];

  const { post, calls } = fakePost({
    '/StudentClassAttendance/getstudentInforegistrationforattendence': () =>
      success({ headerlist: [{ stynumber: 1 }], semlist }),
    '/StudentClassAttendance/getstudentattendancedetail': () =>
      success({
        studentattendancelist: [
          {
            subjectid: '1',
            subjectcode: 'Physics-2',
            individualsubjectcode: '27PHY101',
            Lsubjectcomponentid: '10',
          },
        ],
      }),
    '/StudentClassAttendance/getstudentsubjectpersentage': () =>
      success({ studentAttdsummarylist: records(3, 0) }),
  });

  const attendance = await fetchAttendance(post);
  assert.equal(attendance.registrationCode, '2027EVENSEM');

  const detail = calls.find((call) =>
    call.route.endsWith('/getstudentattendancedetail')
  );
  assert.equal(detail.body.registrationid, 'NEW');
});

test('fetches only the components a subject actually has', async () => {
  const { post, calls } = fakePost({
    '/StudentClassAttendance/getstudentInforegistrationforattendence': () => info,
    '/StudentClassAttendance/getstudentattendancedetail': () =>
      success({
        studentattendancelist: [
          {
            subjectid: '1',
            subjectcode: 'Physics-1',
            individualsubjectcode: '26PHY101',
            Lsubjectcomponentid: '10',
            Tsubjectcomponentid: '11',
          },
          {
            subjectid: '2',
            subjectcode: 'Physics Lab',
            individualsubjectcode: '26PHY102',
            Psubjectcomponentid: '12',
          },
        ],
      }),
    '/StudentClassAttendance/getstudentsubjectpersentage': (body) => {
      const id = body.cmpidkey[0].subjectcomponentid;
      if (id === '10') return success({ studentAttdsummarylist: records(3, 1) });
      if (id === '11') return success({ studentAttdsummarylist: records(1, 0) });
      return success({ studentAttdsummarylist: records(2, 0) });
    },
  });

  const attendance = await fetchAttendance(post);

  assert.equal(attendance.registrationCode, '2026ODDSEM');
  assert.equal(attendance.subjects.length, 2);

  const percentageCalls = calls.filter((call) =>
    call.route.endsWith('/getstudentsubjectpersentage')
  );
  assert.equal(percentageCalls.length, 3, 'L+T plus P, never LT aggregate');
  assert.deepEqual(
    percentageCalls.map((call) => call.body.cmpidkey[0].subjectcomponentid),
    ['10', '11', '12']
  );

  const physics = attendance.subjects[0];
  assert.deepEqual(Object.keys(physics.components), ['L', 'T']);
  assert.deepEqual(physics.components.L, records(3, 1));
  assert.equal(physics.components.P, undefined);

  const lab = attendance.subjects[1];
  assert.deepEqual(Object.keys(lab.components), ['P']);
});

test('a 401 from the portal is reported as an expired session', async () => {
  const { post } = fakePost({
    '/StudentClassAttendance/getstudentInforegistrationforattendence': () => ({
      status: 401,
      json: null,
    }),
  });

  await assert.rejects(fetchAttendance(post), (error) => {
    assert.ok(error instanceof PortalError);
    assert.equal(error.code, 'expired');
    return true;
  });
});

test('a token error message is reported as expired', async () => {
  const { post } = fakePost({
    '/StudentClassAttendance/getstudentInforegistrationforattendence': () => ({
      status: 200,
      json: {
        status: { responseStatus: 'Failure', errors: ['Invalid or expired token'] },
        response: { status: 'Failed' },
      },
    }),
  });

  await assert.rejects(fetchAttendance(post), { name: 'PortalError', code: 'expired' });
});

test('a structureless success response is a failure, not a crash', async () => {
  const { post } = fakePost({
    '/StudentClassAttendance/getstudentInforegistrationforattendence': () => ({
      status: 200,
      json: { status: { responseStatus: 'Success' }, response: {} },
    }),
  });

  await assert.rejects(fetchAttendance(post), { name: 'PortalError', code: 'failed' });
});

test('a failed percentage call aborts the whole fetch', async () => {
  const { post } = fakePost({
    '/StudentClassAttendance/getstudentInforegistrationforattendence': () => info,
    '/StudentClassAttendance/getstudentattendancedetail': () =>
      success({
        studentattendancelist: [
          {
            subjectid: '1',
            subjectcode: 'Physics-1',
            individualsubjectcode: '26PHY101',
            Lsubjectcomponentid: '10',
          },
        ],
      }),
    '/StudentClassAttendance/getstudentsubjectpersentage': () => ({
      status: 200,
      json: {
        status: { responseStatus: 'Failure', errors: ['Unreadable subject'] },
        response: {},
      },
    }),
  });

  await assert.rejects(fetchAttendance(post), (error) => {
    assert.equal(error.code, 'failed');
    return true;
  });
});

test('the portal own words reach the caller, with the step that failed', async () => {
  const { post } = fakePost({
    '/StudentClassAttendance/getstudentInforegistrationforattendence': () => ({
      status: 200,
      json: {
        status: { responseStatus: 'Failure', errors: ['Institute is not valid'] },
        response: null,
      },
    }),
  });

  await assert.rejects(fetchAttendance(post), (error) => {
    assert.equal(error.code, 'failed', 'an invalid institute is not an expired session');
    assert.match(error.message, /Institute is not valid/);
    assert.match(error.message, /info/);
    return true;
  });
});

test('errors sent as objects still surface as text', async () => {
  const { post } = fakePost({
    '/StudentClassAttendance/getstudentInforegistrationforattendence': () => ({
      status: 200,
      json: {
        status: { responseStatus: 'Failure', errors: [{ message: 'Registration not found' }] },
        response: null,
      },
    }),
  });

  await assert.rejects(fetchAttendance(post), (error) => {
    assert.match(error.message, /Registration not found/);
    return true;
  });
});

test('a failed detail step names that step', async () => {
  const { post } = fakePost({
    '/StudentClassAttendance/getstudentInforegistrationforattendence': () => info,
    '/StudentClassAttendance/getstudentattendancedetail': () => ({
      status: 200,
      json: { status: { responseStatus: 'Failure', errors: [] }, response: null },
    }),
  });

  await assert.rejects(fetchAttendance(post), (error) => {
    assert.match(error.message, /detail/);
    assert.match(error.message, /portal status "Failure"/);
    return true;
  });
});
