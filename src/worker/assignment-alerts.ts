import { deliverAlert } from './alerts';
import type { ClassroomAlertCandidate } from './classroom-alerts';
import { appUrl } from './notify';
import type { Env } from './types';

/**
 * Store and publish priority-4 assignment alerts. Shared by the Classroom job
 * and the Gmail fallback so both use the same dedupe keys and wording.
 */
export async function deliverAssignmentAlerts(
  env: Env,
  candidates: ClassroomAlertCandidate[],
  now: number,
  limit: number
): Promise<number> {
  if (candidates.length === 0) return 0;

  const link = `${appUrl(env)}/#classroom`;
  const pending = candidates
    .slice()
    .sort((a, b) => Number(b.dueSoon) - Number(a.dueSoon))
    .slice(0, limit);

  const results = await env.DB.batch(
    pending.map((item) =>
      env.DB.prepare(
        `INSERT OR IGNORE INTO alerts (id, dedupe_key, kind, title, body, link, priority, created_at)
         VALUES (?, ?, 'classroom', ?, NULL, ?, 4, ?)`
      ).bind(crypto.randomUUID(), item.dedupe, item.title, link, now)
    )
  );

  let sent = 0;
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
    if (ok) sent += 1;
  }
  return sent;
}
