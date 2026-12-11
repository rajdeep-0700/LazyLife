import { publishNtfy } from './notify.ts';
import type { Env } from './types';

export type AlertDelivery = {
  dedupe: string;
  title: string;
  priority: number;
  tags: string;
  link: string;
};

/**
 * Publish an alert row that has already been inserted into D1 and record the
 * result on that row. The caller owns the dedupe key.
 */
export async function deliverAlert(
  env: Env,
  alert: AlertDelivery,
  now: number
): Promise<boolean> {
  try {
    const response = await publishNtfy(env, {
      title: alert.title,
      body: 'Tap to open LazyLife.',
      priority: alert.priority,
      tags: alert.tags,
      ...(alert.link ? { click: alert.link } : {}),
    });
    const error = response.ok ? null : (await response.text()).slice(0, 200);
    await env.DB.prepare('UPDATE alerts SET sent_at = ?, error = ? WHERE dedupe_key = ?')
      .bind(response.ok ? now : null, error, alert.dedupe)
      .run();
    return response.ok;
  } catch (error) {
    await env.DB.prepare('UPDATE alerts SET error = ? WHERE dedupe_key = ?')
      .bind(
        error instanceof Error ? error.message.slice(0, 200) : 'publish failed',
        alert.dedupe
      )
      .run();
    return false;
  }
}
