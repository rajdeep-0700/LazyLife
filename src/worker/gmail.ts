import { classifyMail, parseAddress, parseName } from '../classify/rules';
import { deliverAlert } from './alerts';
import { deliverAssignmentAlerts } from './assignment-alerts';
import { classroomAlertFor, type ClassroomAlertCandidate } from './classroom-alerts';
import {
  decodeGmailBody,
  isClassroomAssignmentMail,
  parseClassroomMail,
  type ParsedClassroomMail,
} from './classroom-mail';
import { getGoogleAccessToken } from './google';
import { appUrl } from './notify';
import type { Env } from './types';

type GmailPart = {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPart[];
};

type GmailMessage = {
  id: string;
  threadId?: string;
  internalDate?: string;
  snippet?: string;
  labelIds?: string[];
  payload?: {
    headers?: Array<{ name: string; value: string }>;
    mimeType?: string;
    body?: { data?: string };
    parts?: GmailPart[];
  };
};

export type GmailRunResult = {
  status: 'ok' | 'partial' | 'reconnect' | 'no_token' | 'error';
  listed: number;
  pending: number;
  stored: number;
  assignments: number;
  alerts: number;
  error?: string;
};

const PAGE_SIZE = 500;
// Keep the worst case inside the free plan's 50-subrequest ceiling:
// token + list + existing-id selects + fetches + alert publishes.
const MAX_PER_RUN = 10;
const MAX_LOOKBACK_MS = 14 * 24 * 60 * 60 * 1000;
const OVERLAP_MS = 60 * 60 * 1000;
const ALERT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const ALERT_RETRY_LIMIT = 10;
const MAX_ASSIGNMENT_ALERTS = 3;

function header(message: GmailMessage, name: string): string | null {
  const needle = name.toLowerCase();
  for (const entry of message.payload?.headers ?? []) {
    if (entry.name.toLowerCase() === needle) return entry.value;
  }
  return null;
}

async function gmailFetch(token: string, url: URL): Promise<Response> {
  return fetch(url, { headers: { authorization: `Bearer ${token}` } });
}

async function listMessageIds(
  token: string,
  query: string
): Promise<{ ids: string[]; complete: boolean }> {
  const url = new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages');
  url.searchParams.set('maxResults', String(PAGE_SIZE));
  url.searchParams.set('q', query);

  const response = await gmailFetch(token, url);
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Gmail list failed (${response.status}): ${text.slice(0, 200)}`);
  }

  const body = JSON.parse(text) as { messages?: Array<{ id: string }>; nextPageToken?: string };
  const ids = (body.messages ?? []).map((message) => message.id);
  return { ids, complete: !body.nextPageToken };
}

async function fetchMessage(
  token: string,
  id: string,
  format: 'metadata' | 'full' = 'metadata'
): Promise<GmailMessage> {
  const url = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}`);
  url.searchParams.set('format', format);
  if (format === 'metadata') {
    for (const name of ['From', 'Subject', 'Date', 'List-Unsubscribe']) {
      url.searchParams.append('metadataHeaders', name);
    }
  }

  const response = await gmailFetch(token, url);
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Gmail message ${id} failed (${response.status}): ${text.slice(0, 160)}`);
  }
  return JSON.parse(text) as GmailMessage;
}

/** Extract the text/plain body so a Classroom notification can be parsed. */
function messageText(message: GmailMessage): string {
  const parts: string[] = [];
  const visit = (part?: GmailPart): void => {
    if (!part) return;
    if (part.mimeType === 'text/plain' && part.body?.data) {
      try {
        parts.push(decodeGmailBody(part.body.data));
      } catch {
        // A malformed body part must not break the whole poll.
      }
    }
    for (const child of part.parts ?? []) visit(child);
  };
  visit(message.payload);
  return parts.join('\n');
}

/**
 * Store an assignment discovered from an email. The API row always wins: this
 * only inserts a new row or refreshes an existing Gmail-sourced one.
 */
function gmailAssignmentUpsert(
  env: Env,
  parsed: ParsedClassroomMail,
  now: number
): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO assignments
       (id, external_id, course_id, course_name, title, description, due_at, state, link, source, fetched_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, ?, 'gmail', ?)
     ON CONFLICT(external_id) DO UPDATE SET
       course_id = excluded.course_id,
       course_name = excluded.course_name,
       title = excluded.title,
       due_at = COALESCE(excluded.due_at, assignments.due_at),
       link = COALESCE(excluded.link, assignments.link),
       fetched_at = excluded.fetched_at
     WHERE assignments.source = 'gmail'`
  ).bind(
    crypto.randomUUID(),
    parsed.externalId,
    parsed.courseId,
    parsed.courseName,
    parsed.title,
    parsed.dueAt,
    parsed.link,
    now
  );
}

async function existingIds(env: Env, ids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let index = 0; index < ids.length; index += 90) {
    const chunk = ids.slice(index, index + 90);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = await env.DB.prepare(
      `SELECT gmail_id FROM emails WHERE gmail_id IN (${placeholders})`
    )
      .bind(...chunk)
      .all<{ gmail_id: string }>();
    for (const row of rows.results ?? []) found.add(row.gmail_id);
  }
  return found;
}

async function recordRun(
  env: Env,
  now: number,
  status: string,
  error: string | null,
  advanceCursor: boolean
): Promise<void> {
  const previous = await env.DB.prepare(
    'SELECT consecutive_failures FROM sync_state WHERE job = ?'
  )
    .bind('gmail')
    .first<{ consecutive_failures: number }>();

  const failures =
    status === 'ok' || status === 'partial'
      ? 0
      : (previous?.consecutive_failures ?? 0) + 1;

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
    .bind('gmail', now, advanceCursor ? now : null, status, error?.slice(0, 300) ?? null, failures)
    .run();
}

async function sendAlert(
  env: Env,
  alert: { dedupe: string; title: string; link: string },
  now: number
): Promise<boolean> {
  return deliverAlert(
    env,
    {
      dedupe: alert.dedupe,
      title: alert.title,
      priority: 5,
      tags: 'warning',
      link: alert.link,
    },
    now
  );
}

/** Retry priority-5 alerts that were stored but never delivered. */
async function retryUnsent(env: Env, now: number): Promise<number> {
  const rows = await env.DB.prepare(
    `SELECT dedupe_key, title, link FROM alerts
     WHERE sent_at IS NULL AND priority = 5 AND created_at > ?
     ORDER BY created_at ASC LIMIT ?`
  )
    .bind(now - 2 * 24 * 60 * 60 * 1000, ALERT_RETRY_LIMIT)
    .all<{ dedupe_key: string; title: string; link: string | null }>();

  let sent = 0;
  for (const row of rows.results ?? []) {
    const ok = await sendAlert(
      env,
      { dedupe: row.dedupe_key, title: row.title, link: row.link ?? '' },
      now
    );
    if (ok) sent += 1;
  }
  return sent;
}

export async function runGmailJob(env: Env, now = Date.now()): Promise<GmailRunResult> {
  const token = await getGoogleAccessToken(env, now);

  if (!token.ok) {
    const status = token.reason === 'invalid_grant' ? 'reconnect' : token.reason === 'no_token' ? 'no_token' : 'error';
    await recordRun(env, now, status, token.detail, false);
    return { status, listed: 0, pending: 0, stored: 0, assignments: 0, alerts: 0, error: token.detail };
  }

  try {
    const state = await env.DB.prepare(
      'SELECT last_success_at FROM sync_state WHERE job = ?'
    )
      .bind('gmail')
      .first<{ last_success_at: number | null }>();

    const since = state?.last_success_at
      ? Math.max(state.last_success_at - OVERLAP_MS, now - MAX_LOOKBACK_MS)
      : now - MAX_LOOKBACK_MS;

    const listing = await listMessageIds(token.token, `after:${Math.floor(since / 1000)}`);
    const known = await existingIds(env, listing.ids);
    const pending = listing.ids.filter((id) => !known.has(id));

    const knownRows = await env.DB.prepare('SELECT external_id FROM assignments').all<{
      external_id: string;
    }>();
    const knownAssignments = new Set((knownRows.results ?? []).map((row) => row.external_id));

    let stored = 0;
    let assignments = 0;
    let alerts = 0;
    let firstError: string | null = null;
    const candidates: ClassroomAlertCandidate[] = [];

    for (const id of pending.slice(0, MAX_PER_RUN)) {
      let message: GmailMessage;
      try {
        message = await fetchMessage(token.token, id);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        // A message deleted between list and fetch is gone for good; do not let it
        // pin the cursor forever. Everything else is transient and must retry.
        if (!detail.includes('(404)')) firstError ??= detail;
        continue;
      }

      let from = header(message, 'From') ?? '';
      let subject = header(message, 'Subject') ?? '';
      const snippet = message.snippet ?? '';

      let parsed: ParsedClassroomMail | null = null;
      if (isClassroomAssignmentMail(from, subject)) {
        try {
          message = await fetchMessage(token.token, id, 'full');
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          // A deleted message is already gone; store what metadata we have and
          // let the cursor advance. Everything else retries next run.
          if (detail.includes('(404)')) {
            parsed = null;
          } else {
            firstError ??= detail;
            continue;
          }
        }
        if (message.payload?.parts || message.payload?.body) {
          from = header(message, 'From') ?? from;
          subject = header(message, 'Subject') ?? subject;
          parsed = parseClassroomMail({
            from,
            subject,
            text: messageText(message),
            emailDateMs: Number(message.internalDate) || now,
          });
        }
      }

      const listUnsubscribe = header(message, 'List-Unsubscribe') !== null;
      const classification = classifyMail({
        from,
        subject,
        snippet,
        hasListUnsubscribe: listUnsubscribe,
      });

      const address = parseAddress(from);
      const receivedAt = Number(message.internalDate) || now;
      const fetchedAt = now;

      const statements: D1PreparedStatement[] = [
        env.DB.prepare(
          `INSERT OR IGNORE INTO emails
             (id, gmail_id, thread_id, from_addr, from_name, subject, snippet,
              received_at, labels, category, is_urgent, raw, fetched_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          message.id,
          message.id,
          message.threadId ?? null,
          address,
          parseName(from),
          subject,
          snippet,
          receivedAt,
          (message.labelIds ?? []).join(','),
          classification.category,
          classification.isUrgent ? 1 : 0,
          JSON.stringify({ headers: message.payload?.headers ?? [] }),
          fetchedAt
        ),
      ];

      if (parsed) statements.push(gmailAssignmentUpsert(env, parsed, now));

      const results = await env.DB.batch(statements);
      if ((results[0]?.meta.changes ?? 0) === 0) continue;
      stored += 1;

      if (parsed && (results[1]?.meta.changes ?? 0) > 0) {
        assignments += 1;
        if (receivedAt >= now - ALERT_MAX_AGE_MS) {
          const candidate = classroomAlertFor(
            {
              externalId: parsed.externalId,
              title: parsed.title,
              state: null,
              dueAt: parsed.dueAt,
            },
            { now, firstRun: false, known: knownAssignments.has(parsed.externalId) }
          );
          if (candidate) candidates.push(candidate);
        }
      }

      if (classification.priority !== 5 || classification.reason === null) continue;
      if (receivedAt < now - ALERT_MAX_AGE_MS) continue;

      const dedupe = `gmail:${message.id}`;
      const title = `${classification.label} - open app`;
      const link = `${appUrl(env)}/#mail`;
      const alertInsert = await env.DB.prepare(
        `INSERT OR IGNORE INTO alerts (id, dedupe_key, kind, title, body, link, priority, created_at)
         VALUES (?, ?, 'mail', ?, NULL, ?, 5, ?)`
      )
        .bind(crypto.randomUUID(), dedupe, title, link, now)
        .run();

      if ((alertInsert.meta.changes ?? 0) > 0) {
        const ok = await sendAlert(env, { dedupe, title, link }, now);
        if (ok) alerts += 1;
      }
    }

    alerts += await deliverAssignmentAlerts(env, candidates, now, MAX_ASSIGNMENT_ALERTS);
    alerts += await retryUnsent(env, now);

    const complete = listing.complete && pending.length <= MAX_PER_RUN && firstError === null;
    const status = complete ? 'ok' : 'partial';
    await recordRun(env, now, status, firstError, complete);

    return {
      status,
      listed: listing.ids.length,
      pending: pending.length,
      stored,
      assignments,
      alerts,
      ...(firstError ? { error: firstError } : {}),
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    await recordRun(env, now, 'error', detail, false);
    return { status: 'error', listed: 0, pending: 0, stored: 0, assignments: 0, alerts: 0, error: detail };
  }
}
