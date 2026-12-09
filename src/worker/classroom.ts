import { classroomDueAt, type ClassroomDate, type ClassroomTime } from './classroom-time';
import {
  classroomAlertFor,
  isSubmitted,
  type ClassroomAlertCandidate,
} from './classroom-alerts';
import { deliverAlert } from './alerts';
import { getGoogleAccessToken } from './google';
import { appUrl } from './notify';
import type { Env } from './types';

export type ClassroomRunResult = {
  status: 'ok' | 'partial' | 'reconnect' | 'no_token' | 'error';
  courses: number;
  coursework: number;
  stored: number;
  alerts: number;
  error?: string;
};

type Course = {
  id: string;
  name: string;
  section?: string | null;
  room?: string | null;
};

type Coursework = {
  id: string;
  courseId: string;
  title: string;
  description?: string | null;
  dueDate?: ClassroomDate | null;
  dueTime?: ClassroomTime | null;
  alternateLink?: string | null;
  workType?: string | null;
};

type Submission = {
  courseWorkId: string;
  state?: string | null;
};

type AssignmentRow = {
  id: string;
  externalId: string;
  courseId: string;
  courseName: string;
  title: string;
  description: string | null;
  dueAt: number | null;
  state: string | null;
  link: string | null;
  fetchedAt: number;
};

const MAX_COURSES = 25;
const MAX_ALERTS_PER_RUN = 5;
const ALERT_RETRY_AGE_MS = 2 * 24 * 60 * 60 * 1000;

class ClassroomHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function classroomGet<T>(token: string, url: URL): Promise<T> {
  const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  const text = await response.text();
  if (!response.ok) {
    throw new ClassroomHttpError(
      response.status,
      `Classroom ${url.pathname} failed (${response.status}): ${text.slice(0, 200)}`
    );
  }
  return JSON.parse(text) as T;
}

async function listCourses(token: string): Promise<Course[]> {
  const url = new URL('https://classroom.googleapis.com/v1/courses');
  url.searchParams.set('studentId', 'me');
  url.searchParams.set('courseStates', 'ACTIVE');
  url.searchParams.set('pageSize', '100');
  url.searchParams.set('fields', 'courses(id,name,section,room),nextPageToken');

  const body = await classroomGet<{ courses?: Course[]; nextPageToken?: string }>(token, url);
  if (body.nextPageToken) {
    throw new ClassroomHttpError(413, 'Classroom returned more than 100 active courses');
  }
  return body.courses ?? [];
}

async function listCoursework(token: string, courseId: string): Promise<Coursework[]> {
  const url = new URL(
    `https://classroom.googleapis.com/v1/courses/${encodeURIComponent(courseId)}/courseWork`
  );
  url.searchParams.set('courseWorkStates', 'PUBLISHED');
  url.searchParams.set('orderBy', 'dueDate asc');
  url.searchParams.set('pageSize', '100');
  url.searchParams.set(
    'fields',
    'courseWork(id,courseId,title,description,dueDate,dueTime,alternateLink,workType),nextPageToken'
  );

  const body = await classroomGet<{ courseWork?: Coursework[]; nextPageToken?: string }>(
    token,
    url
  );
  if (body.nextPageToken) {
    throw new ClassroomHttpError(413, `Course ${courseId} has more than 100 coursework items`);
  }
  return body.courseWork ?? [];
}

async function listSubmissions(token: string, courseId: string): Promise<Map<string, string>> {
  const url = new URL(
    `https://classroom.googleapis.com/v1/courses/${encodeURIComponent(courseId)}/courseWork/-/studentSubmissions`
  );
  url.searchParams.set('userId', 'me');
  url.searchParams.set('pageSize', '100');
  url.searchParams.set('fields', 'studentSubmissions(courseWorkId,state),nextPageToken');

  const body = await classroomGet<{
    studentSubmissions?: Submission[];
    nextPageToken?: string;
  }>(token, url);
  if (body.nextPageToken) {
    throw new ClassroomHttpError(413, `Course ${courseId} has more than 100 submissions`);
  }

  const states = new Map<string, string>();
  for (const submission of body.studentSubmissions ?? []) {
    if (submission.state) states.set(submission.courseWorkId, submission.state);
  }
  return states;
}

async function recordRun(
  env: Env,
  now: number,
  status: ClassroomRunResult['status'],
  error: string | null,
  success: boolean
): Promise<void> {
  const previous = await env.DB.prepare(
    'SELECT consecutive_failures FROM sync_state WHERE job = ?'
  )
    .bind('classroom')
    .first<{ consecutive_failures: number }>();

  const failures = success ? 0 : (previous?.consecutive_failures ?? 0) + 1;

  await env.DB.prepare(
    `INSERT INTO sync_state (job, last_run_at, last_success_at, status, error, consecutive_failures)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(job) DO UPDATE SET
       last_run_at = excluded.last_run_at,
       last_success_at = COALESCE(excluded.last_success_at, sync_state.last_success_at),
       status = excluded.status,
       error = excluded.error,
       consecutive_failures = excluded.consecutive_failures`
  )
    .bind(
      'classroom',
      now,
      success ? now : null,
      status,
      error?.slice(0, 300) ?? null,
      failures
    )
    .run();
}

function cleanTitle(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, 300);
}

async function retryUnsent(env: Env, now: number): Promise<number> {
  const rows = await env.DB.prepare(
    `SELECT dedupe_key, title FROM alerts
     WHERE kind = 'classroom' AND sent_at IS NULL AND created_at > ?
     ORDER BY created_at ASC LIMIT 3`
  )
    .bind(now - ALERT_RETRY_AGE_MS)
    .all<{ dedupe_key: string; title: string }>();

  let sent = 0;
  for (const row of rows.results ?? []) {
    const ok = await deliverAlert(
      env,
      {
        dedupe: row.dedupe_key,
        title: row.title,
        priority: 4,
        tags: 'calendar',
        link: `${appUrl(env)}/#classroom`,
      },
      now
    );
    if (ok) sent += 1;
  }
  return sent;
}

function courseUpserts(env: Env, courses: Course[], now: number): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  for (let index = 0; index < courses.length; index += 8) {
    const chunk = courses.slice(index, index + 8);
    const placeholders = chunk.map(() => '(?,?,?,?,?)').join(',');
    const values = chunk.flatMap((course) => [
      course.id,
      course.name,
      course.section ?? null,
      course.room ?? null,
      now,
    ]);
    statements.push(
      env.DB.prepare(
        `INSERT INTO courses (id, name, section, room, updated_at)
         VALUES ${placeholders}
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           section = excluded.section,
           room = excluded.room,
           updated_at = excluded.updated_at`
      ).bind(...values)
    );
  }
  return statements;
}

function assignmentUpserts(env: Env, rows: AssignmentRow[]): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  for (let index = 0; index < rows.length; index += 8) {
    const chunk = rows.slice(index, index + 8);
    const placeholders = chunk.map(() => '(?,?,?,?,?,?,?,?,?,?,?)').join(',');
    const values = chunk.flatMap((row) => [
      row.id,
      row.externalId,
      row.courseId,
      row.courseName,
      row.title,
      row.description,
      row.dueAt,
      row.state,
      row.link,
      'api',
      row.fetchedAt,
    ]);
    statements.push(
      env.DB.prepare(
        `INSERT INTO assignments
           (id, external_id, course_id, course_name, title, description, due_at, state, link, source, fetched_at)
         VALUES ${placeholders}
         ON CONFLICT(external_id) DO UPDATE SET
           course_id = excluded.course_id,
           course_name = excluded.course_name,
           title = excluded.title,
           description = excluded.description,
           due_at = excluded.due_at,
           state = excluded.state,
           link = excluded.link,
           source = 'api',
           fetched_at = excluded.fetched_at`
      ).bind(...values)
    );
  }
  return statements;
}

export async function runClassroomJob(
  env: Env,
  now = Date.now()
): Promise<ClassroomRunResult> {
  const token = await getGoogleAccessToken(env, now);
  if (!token.ok) {
    const status =
      token.reason === 'invalid_grant'
        ? 'reconnect'
        : token.reason === 'no_token'
          ? 'no_token'
          : 'error';
    await recordRun(env, now, status, token.detail, false);
    return { status, courses: 0, coursework: 0, stored: 0, alerts: 0, error: token.detail };
  }

  try {
    const previous = await env.DB.prepare(
      'SELECT last_success_at FROM sync_state WHERE job = ?'
    )
      .bind('classroom')
      .first<{ last_success_at: number | null }>();
    const firstRun = !previous?.last_success_at;

    const knownRows = await env.DB.prepare('SELECT external_id FROM assignments').all<{
      external_id: string;
    }>();
    const known = new Set((knownRows.results ?? []).map((row) => row.external_id));

    const courses = await listCourses(token.token);
    const rows: AssignmentRow[] = [];
    const candidates: ClassroomAlertCandidate[] = [];
    const upserts = courseUpserts(env, courses, now);

    let firstError: string | null = null;
    let fetchedCourses = 0;
    let courseworkCount = 0;
    let inboxAlerts = 0;
    let permissionDenied = 0;

    for (const course of courses.slice(0, MAX_COURSES)) {
      try {
        const [coursework, submissions] = await Promise.all([
          listCoursework(token.token, course.id),
          listSubmissions(token.token, course.id),
        ]);
        fetchedCourses += 1;
        courseworkCount += coursework.length;

        for (const work of coursework) {
          const externalId = `classroom:${work.id}`;
          const state = submissions.get(work.id) ?? null;
          const dueAt = classroomDueAt(work.dueDate, work.dueTime);
          const title = cleanTitle(work.title);

          rows.push({
            id: crypto.randomUUID(),
            externalId,
            courseId: course.id,
            courseName: course.name,
            title,
            description: work.description ? work.description.slice(0, 2000) : null,
            dueAt,
            state,
            link: work.alternateLink ?? null,
            fetchedAt: now,
          });

          if (isSubmitted(state)) continue;

          const candidate = classroomAlertFor(
            { externalId, title, state, dueAt },
            { now, firstRun, known: known.has(externalId) }
          );
          if (candidate) candidates.push(candidate);
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        if (error instanceof ClassroomHttpError && error.status === 401) {
          await recordRun(env, now, 'reconnect', detail, false);
          return {
            status: 'reconnect',
            courses: courses.length,
            coursework: courseworkCount,
            stored: 0,
            alerts: 0,
            error: detail,
          };
        }
        // A single forbidden course should not abort the whole sync. If every
        // course is forbidden, the Classroom scope is missing and the owner
        // must re-consent; that case is handled after the loop.
        if (error instanceof ClassroomHttpError && error.status === 403) {
          permissionDenied += 1;
        }
        firstError ??= detail;
      }
    }

    const attempted = Math.min(courses.length, MAX_COURSES);
    if (attempted > 0 && fetchedCourses === 0 && permissionDenied === attempted) {
      const detail = firstError ?? 'Classroom permission denied';
      await recordRun(env, now, 'reconnect', detail, false);
      return {
        status: 'reconnect',
        courses: courses.length,
        coursework: 0,
        stored: 0,
        alerts: 0,
        error: detail,
      };
    }

    if (rows.length > 0) {
      await env.DB.batch(upserts.concat(assignmentUpserts(env, rows)));
    } else if (upserts.length > 0) {
      await env.DB.batch(upserts);
    }

    const link = `${appUrl(env)}/#classroom`;
    const pending = candidates
      .sort((a, b) => Number(b.dueSoon) - Number(a.dueSoon))
      .slice(0, MAX_ALERTS_PER_RUN)
      .map(({ dedupe, title }) => ({ dedupe, title }));

    if (pending.length > 0) {
      const inserts = pending.map((item) =>
        env.DB.prepare(
          `INSERT OR IGNORE INTO alerts (id, dedupe_key, kind, title, body, link, priority, created_at)
           VALUES (?, ?, 'classroom', ?, NULL, ?, 4, ?)`
        ).bind(crypto.randomUUID(), item.dedupe, item.title, link, now)
      );
      const results = await env.DB.batch(inserts);

      for (let index = 0; index < pending.length; index += 1) {
        if ((results[index]?.meta.changes ?? 0) === 0) continue;
        const ok = await deliverAlert(
          env,
          {
            dedupe: pending[index].dedupe,
            title: pending[index].title,
            priority: 4,
            tags: 'calendar',
            link,
          },
          now
        );
        if (ok) inboxAlerts += 1;
      }
    }

    inboxAlerts += await retryUnsent(env, now);

    if (courses.length > MAX_COURSES) {
      firstError ??= `Only the first ${MAX_COURSES} active courses were synced`;
    }

    const success = firstError === null && fetchedCourses === courses.length;
    const status = success ? 'ok' : 'partial';
    await recordRun(env, now, status, firstError, success);

    return {
      status,
      courses: courses.length,
      coursework: courseworkCount,
      stored: rows.length,
      alerts: inboxAlerts,
      ...(firstError ? { error: firstError } : {}),
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const reconnect =
      error instanceof ClassroomHttpError && (error.status === 401 || error.status === 403);
    const status = reconnect ? 'reconnect' : 'error';
    await recordRun(env, now, status, detail, false);
    return { status, courses: 0, coursework: 0, stored: 0, alerts: 0, error: detail };
  }
}
