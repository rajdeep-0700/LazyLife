import { classifyMail, parseAddress, parseName } from '../classify/rules';
import { getGoogleAccessToken } from './google';
import { appUrl, publishNtfy } from './notify';
import type { Env } from './types';

type GmailMessage = {
  id: string;
  threadId?: string;
  internalDate?: string;
  snippet?: string;
  labelIds?: string[];
  payload?: {
    headers?: Array<{ name: string; value: string }>;
  };
};

export type GmailRunResult = {
  status: 'ok' | 'partial' | 'reconnect' | 'no_token' | 'error';
  listed: number;
  pending: number;
  stored: number;
  alerts: number;
  error?: string;
};

const PAGE_SIZE = 500;
const MAX_PER_RUN = 25;
const MAX_LOOKBACK_MS = 14 * 24 * 60 * 60 * 1000;
const OVERLAP_MS = 60 * 60 * 1000;
const ALERT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const ALERT_RETRY_LIMIT = 10;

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

async function fetchMessage(token: string, id: string): Promise<GmailMessage> {
  const url = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}`);
  url.searchParams.set('format', 'metadata');
  for (const name of ['From', 'Subject', 'Date', 'List-Unsubscribe']) {
    url.searchParams.append('metadataHeaders', name);
  }

  const response = await gmailFetch(token, url);
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Gmail message ${id} failed (${response.status}): ${text.slice(0, 160)}`);
  }
  return JSON.parse(text) as GmailMessage;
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
  try {
    const response = await publishNtfy(env, {
      title: alert.title,
      body: 'Tap to open LazyLife.',
      priority: 5,
      tags: 'warning',
      ...(alert.link ? { click: alert.link } : {}),
    });
    const error = response.ok ? null : (await response.text()).slice(0, 200);
    await env.DB.prepare(
      'UPDATE alerts SET sent_at = ?, error = ? WHERE dedupe_key = ?'
    )
      .bind(response.ok ? now : null, error, alert.dedupe)
      .run();
    return response.ok;
  } catch (error) {
    await env.DB.prepare(
      'UPDATE alerts SET error = ? WHERE dedupe_key = ?'
    )
      .bind(error instanceof Error ? error.message.slice(0, 200) : 'publish failed', alert.dedupe)
      .run();
    return false;
  }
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
    return { status, listed: 0, pending: 0, stored: 0, alerts: 0, error: token.detail };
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

    let stored = 0;
    let alerts = 0;
    let firstError: string | null = null;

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

      const from = header(message, 'From') ?? '';
      const subject = header(message, 'Subject') ?? '';
      const snippet = message.snippet ?? '';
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

      const inserted = await env.DB.prepare(
        `INSERT OR IGNORE INTO emails
           (id, gmail_id, thread_id, from_addr, from_name, subject, snippet,
            received_at, labels, category, is_urgent, raw, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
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
        )
        .run();

      if ((inserted.meta.changes ?? 0) === 0) continue;
      stored += 1;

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

    alerts += await retryUnsent(env, now);

    const complete = listing.complete && pending.length <= MAX_PER_RUN && firstError === null;
    const status = complete ? 'ok' : 'partial';
    await recordRun(env, now, status, firstError, complete);

    return {
      status,
      listed: listing.ids.length,
      pending: pending.length,
      stored,
      alerts,
      ...(firstError ? { error: firstError } : {}),
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    await recordRun(env, now, 'error', detail, false);
    return { status: 'error', listed: 0, pending: 0, stored: 0, alerts: 0, error: detail };
  }
}
