/**
 * Manual portal attendance sync behind a secret hook.
 *
 * One request from a logged-in portal tab carries the short-lived bearer
 * token. The Worker fetches attendance, writes a snapshot, and raises a
 * priority-4 alert only when a subject crosses below the threshold. The token
 * lives in memory for this request and is never persisted or logged.
 */

import {
  aggregateComponents,
  attendancePct,
  canMiss,
  isBelowThreshold,
  mustAttend,
  parseSubject,
  type ComponentCount,
  type Counts,
} from '../portal/attendance.ts';
import {
  bundlePost,
  fetchAttendance,
  PortalError,
  type PortalAttendance,
  type PortalBundle,
  type PortalPost,
} from '../portal/client.ts';
import { deliverAlert } from './alerts.ts';
import { appUrl } from './notify.ts';
import type { Env } from './types';

export type PortalHookPayload = PortalBundle;

export type PortalRunStatus = 'ok' | 'expired' | 'failed';

export type PortalRunResult = {
  status: PortalRunStatus;
  error?: string;
  subjects: number;
  alerts: number;
  capturedAt?: number;
};

export type PortalHookDeps = {
  /** Override the portal transport in tests. */
  post?: PortalPost;
};

type SnapshotRow = {
  subject_code: string;
  component: string;
  attended: number | null;
  held: number | null;
};

type AttendanceInsertRow = {
  id: string;
  subject_code: string;
  subject_name: string;
  component: string;
  attended: number;
  held: number;
  pct: number | null;
  captured_at: number;
  semester: string;
};

type AlertCandidate = { dedupe: string; title: string; subjectCode: string };

export function isValidPortalPayload(value: unknown): value is PortalHookPayload {
  if (typeof value !== 'object' || value === null) return false;
  const { info, detail, percentages } = value as Record<string, unknown>;
  if (typeof info !== 'object' || info === null) return false;
  if (typeof detail !== 'object' || detail === null) return false;
  if (typeof percentages !== 'object' || percentages === null) return false;

  const keys = Object.keys(percentages);
  if (keys.length > 200) return false;
  return keys.every((key) => {
    const entry = (percentages as Record<string, unknown>)[key];
    return typeof entry === 'object' && entry !== null;
  });
}

async function readThreshold(env: Env): Promise<number> {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?')
    .bind('attendance_threshold')
    .first<{ value: string }>();
  const parsed = Number.parseFloat(row?.value ?? '');
  return Number.isFinite(parsed) && parsed > 0 && parsed < 1 ? parsed : 0.75;
}

async function readPreviousSnapshot(
  env: Env,
  now: number,
  semester: string
): Promise<Map<string, ComponentCount[]>> {
  const rows = await env.DB.prepare(
    `SELECT subject_code, component, attended, held FROM attendance
     WHERE semester = ? AND captured_at = (
       SELECT MAX(captured_at) FROM attendance WHERE semester = ? AND captured_at < ?
     )`
  )
    .bind(semester, semester, now)
    .all<SnapshotRow>();

  const bySubject = new Map<string, ComponentCount[]>();
  for (const row of rows.results ?? []) {
    const components = bySubject.get(row.subject_code) ?? [];
    components.push({
      component: row.component as ComponentCount['component'],
      attended: row.attended ?? 0,
      held: row.held ?? 0,
    });
    bySubject.set(row.subject_code, components);
  }
  return bySubject;
}

function aggregateOf(counts: Counts | null): number | null {
  return counts ? attendancePct(counts) : null;
}

function crossingAlerts(
  subjects: PortalAttendance['subjects'],
  threshold: number,
  previous: Map<string, ComponentCount[]>,
  registrationCode: string
): AlertCandidate[] {
  const candidates: AlertCandidate[] = [];

  for (const subject of subjects) {
    const parsed = parseSubject(subject, subject.components);
    if (!parsed.aggregate || parsed.aggregate.held === 0) continue;
    if (!isBelowThreshold(parsed.aggregate, threshold)) continue;

    // Only alert on a real crossing. A subject already below on its first
    // snapshot is surfaced in the UI instead of paging once more.
    const priorComponents = previous.get(parsed.subjectKey);
    if (!priorComponents) continue;
    const prior = aggregateOf(aggregateComponents(priorComponents)?.counts ?? null);
    if (prior === null || prior < threshold) continue;

    candidates.push({
      dedupe: `attendance:${parsed.subjectKey}:cross:${registrationCode}`,
      title: `Attendance below ${Math.round(threshold * 100)}% - ${parsed.subjectName}`,
      subjectCode: parsed.subjectKey,
    });
  }

  return candidates;
}

async function writeSnapshot(
  env: Env,
  attendance: PortalAttendance,
  now: number
): Promise<{ subjects: number }> {
  const rows: AttendanceInsertRow[] = [];

  for (const subject of attendance.subjects) {
    const parsed = parseSubject(subject, subject.components);
    if (parsed.components.length === 0) continue;
    for (const component of parsed.components) {
      rows.push({
        id: crypto.randomUUID(),
        subject_code: parsed.subjectKey,
        subject_name: parsed.subjectName,
        component: component.component,
        attended: component.attended,
        held: component.held,
        pct: attendancePct(component),
        captured_at: now,
        semester: attendance.registrationCode,
      });
    }
  }

  if (rows.length === 0) return { subjects: 0 };

  await env.DB.batch(
    rows.map((row) =>
      env.DB.prepare(
        `INSERT INTO attendance (id, subject_code, subject_name, component, attended, held, pct, captured_at, semester)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        row.id,
        row.subject_code,
        row.subject_name,
        row.component,
        row.attended,
        row.held,
        row.pct,
        row.captured_at,
        row.semester
      )
    )
  );

  const subjectCount = new Set(rows.map((row) => row.subject_code)).size;
  return { subjects: subjectCount };
}

async function deliverCrossingAlerts(
  env: Env,
  candidates: AlertCandidate[],
  now: number
): Promise<number> {
  if (candidates.length === 0) return 0;

  const link = `${appUrl(env)}/#attendance`;
  const results = await env.DB.batch(
    candidates.map((candidate) =>
      env.DB.prepare(
        `INSERT OR IGNORE INTO alerts (id, dedupe_key, kind, title, body, link, priority, created_at)
         VALUES (?, ?, 'attendance', ?, NULL, ?, 4, ?)`
      ).bind(crypto.randomUUID(), candidate.dedupe, candidate.title, link, now)
    )
  );

  let sent = 0;
  for (let index = 0; index < candidates.length; index += 1) {
    if ((results[index]?.meta.changes ?? 0) === 0) continue;
    const ok = await deliverAlert(
      env,
      {
        dedupe: candidates[index].dedupe,
        title: candidates[index].title,
        priority: 4,
        tags: 'warning',
        link,
      },
      now
    );
    if (ok) sent += 1;
  }
  return sent;
}

async function recordRun(
  env: Env,
  now: number,
  status: PortalRunStatus,
  detail: string | null
): Promise<void> {
  const previous = await env.DB.prepare(
    'SELECT consecutive_failures FROM sync_state WHERE job = ?'
  )
    .bind('portal')
    .first<{ consecutive_failures: number }>();

  const success = status === 'ok';
  const failures = success ? 0 : (previous?.consecutive_failures ?? 0) + 1;

  await env.DB.prepare(
    `INSERT INTO sync_state (job, last_run_at, last_success_at, status, error, consecutive_failures)
     VALUES ('portal', ?, ?, ?, ?, ?)
     ON CONFLICT(job) DO UPDATE SET
       last_run_at = excluded.last_run_at,
       last_success_at = COALESCE(excluded.last_success_at, sync_state.last_success_at),
       status = excluded.status,
       error = excluded.error,
       consecutive_failures = excluded.consecutive_failures`
  )
    .bind(now, success ? now : null, status, detail?.slice(0, 300) ?? null, failures)
    .run();
}

export async function runPortalHook(
  env: Env,
  payload: PortalHookPayload,
  now: number,
  deps: PortalHookDeps = {}
): Promise<PortalRunResult> {
  const threshold = await readThreshold(env);

  let attendance: PortalAttendance;
  try {
    attendance = await fetchAttendance(deps.post ?? bundlePost(payload));
  } catch (error) {
    const portalError = error instanceof PortalError ? error : null;
    const status: PortalRunStatus = portalError?.code === 'expired' ? 'expired' : 'failed';
    const detail = portalError?.message ?? 'Portal sync failed';
    await recordRun(env, now, status, detail);
    return { status, error: detail, subjects: 0, alerts: 0 };
  }

  // Everything below runs only after a fully successful fetch, so a malformed
  // response can never leave a partial snapshot behind.
  const semester = attendance.registrationCode;
  const previous = await readPreviousSnapshot(env, now, semester);
  const written = await writeSnapshot(env, attendance, now);
  if (written.subjects === 0) {
    const detail = 'The portal returned no attendance records';
    await recordRun(env, now, 'failed', detail);
    return { status: 'failed', error: detail, subjects: 0, alerts: 0 };
  }

  const candidates = crossingAlerts(
    attendance.subjects,
    threshold,
    previous,
    attendance.registrationCode
  );
  const sent = await deliverCrossingAlerts(env, candidates, now);
  await recordRun(env, now, 'ok', null);

  return { status: 'ok', subjects: written.subjects, alerts: sent, capturedAt: now };
}

export type AttendanceSummaryComponent = {
  component: string;
  attended: number;
  held: number;
  pct: number | null;
};

export type AttendanceWeakComponent = {
  component: string;
  pct: number | null;
  mustAttend: number;
};

export type AttendanceSummarySubject = {
  code: string;
  name: string;
  aggregateLabel: string;
  attended: number;
  held: number;
  pct: number | null;
  canMiss: number;
  mustAttend: number;
  below: boolean;
  weak: AttendanceWeakComponent[];
  components: AttendanceSummaryComponent[];
};

export type AttendanceSemester = {
  code: string;
  capturedAt: number | null;
};

export type AttendanceSummary = {
  capturedAt: number | null;
  threshold: number;
  /** Semester the returned subjects belong to. */
  semester: string | null;
  /** Every semester with a stored snapshot, newest first. */
  semesters: AttendanceSemester[];
  subjects: AttendanceSummarySubject[];
};

/** Latest stored snapshot for one semester, shaped for the Attendance screen. */
export async function readAttendanceSummary(
  env: Env,
  requested: string | null = null
): Promise<AttendanceSummary> {
  const threshold = await readThreshold(env);
  const semesterRows = await env.DB.prepare(
    `SELECT semester, MAX(captured_at) AS captured_at FROM attendance
     WHERE semester IS NOT NULL
     GROUP BY semester
     ORDER BY captured_at DESC`
  ).all<{ semester: string; captured_at: number | null }>();

  const semesters: AttendanceSemester[] = (semesterRows.results ?? [])
    .filter((row) => typeof row.semester === 'string' && row.semester.length > 0)
    .map((row) => ({ code: row.semester, capturedAt: row.captured_at ?? null }));

  const selected = semesters.find((entry) => entry.code === requested) ?? semesters[0] ?? null;
  if (!selected || selected.capturedAt === null) {
    return { capturedAt: null, threshold, semester: null, semesters, subjects: [] };
  }

  const capturedAt = selected.capturedAt;
  const rows = await env.DB.prepare(
    `SELECT subject_code, subject_name, component, attended, held
     FROM attendance WHERE semester = ? AND captured_at = ? ORDER BY subject_code`
  )
    .bind(selected.code, capturedAt)
    .all<{
      subject_code: string;
      subject_name: string | null;
      component: string;
      attended: number | null;
      held: number | null;
    }>();

  const grouped = new Map<string, { name: string; components: ComponentCount[] }>();
  for (const row of rows.results ?? []) {
    const entry = grouped.get(row.subject_code) ?? {
      name: row.subject_name || row.subject_code,
      components: [],
    };
    entry.components.push({
      component: row.component as ComponentCount['component'],
      attended: row.attended ?? 0,
      held: row.held ?? 0,
    });
    grouped.set(row.subject_code, entry);
  }

  const subjects: AttendanceSummarySubject[] = [];
  for (const [code, entry] of grouped) {
    const aggregate = aggregateComponents(entry.components);
    if (!aggregate) continue;

    const components: AttendanceSummaryComponent[] = entry.components.map((component) => ({
      component: component.component,
      attended: component.attended,
      held: component.held,
      pct: attendancePct(component),
    }));

    // JIIT checks the aggregate and each component. A 76% subject with 72%
    // lectures is still a risk, so both must be surfaced.
    const weak: AttendanceWeakComponent[] = components
      .filter((component) => isBelowThreshold(component, threshold))
      .map((component) => ({
        component: component.component,
        pct: component.pct,
        mustAttend: mustAttend(component, threshold),
      }));

    subjects.push({
      code,
      name: entry.name,
      aggregateLabel: aggregate.label,
      attended: aggregate.counts.attended,
      held: aggregate.counts.held,
      pct: attendancePct(aggregate.counts),
      canMiss: canMiss(aggregate.counts, threshold),
      mustAttend: mustAttend(aggregate.counts, threshold),
      below: isBelowThreshold(aggregate.counts, threshold) || weak.length > 0,
      weak,
      components,
    });
  }

  subjects.sort(
    (a, b) =>
      Number(b.below) - Number(a.below) ||
      (a.pct ?? 1) - (b.pct ?? 1) ||
      a.name.localeCompare(b.name)
  );

  return { capturedAt, threshold, semester: selected.code, semesters, subjects };
}

const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

export const MIN_THRESHOLD_PERCENT = 50;
export const MAX_THRESHOLD_PERCENT = 100;

/**
 * Validate a target percentage from the UI. Returns a 0..1 fraction or null.
 * Below 50% is rejected: it is not an attendance target anyone acts on, and it
 * would turn "can miss" into a meaningless number.
 */
export function parseThresholdPercent(value: unknown): number | null {
  const percent = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(percent)) return null;
  if (percent < MIN_THRESHOLD_PERCENT || percent > MAX_THRESHOLD_PERCENT) return null;
  return Math.round(percent) / 100;
}

/**
 * Daily digest nudge: if the last successful portal sync is a week old, remind
 * once per week. Never fetches the portal; it only reads sync_state.
 */
export async function runAttendanceStaleNudge(env: Env, now: number): Promise<number> {
  const sync = await env.DB.prepare(
    'SELECT last_success_at FROM sync_state WHERE job = ?'
  )
    .bind('portal')
    .first<{ last_success_at: number | null }>();

  if (!sync?.last_success_at || now - sync.last_success_at < STALE_AFTER_MS) return 0;

  const dedupe = `attendance:stale:${Math.floor(now / STALE_AFTER_MS)}`;
  const title = 'Portal attendance is a week old - sync again';
  const link = `${appUrl(env)}/#attendance`;

  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO alerts (id, dedupe_key, kind, title, body, link, priority, created_at)
     VALUES (?, ?, 'attendance', ?, NULL, ?, 4, ?)`
  )
    .bind(crypto.randomUUID(), dedupe, title, link, now)
    .run();

  if ((inserted.meta.changes ?? 0) === 0) return 0;
  const ok = await deliverAlert(
    env,
    { dedupe, title, priority: 4, tags: 'warning', link },
    now
  );
  return ok ? 1 : 0;
}
