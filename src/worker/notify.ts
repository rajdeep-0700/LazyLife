import type { Env } from './types';

export type NtfyMessage = {
  title: string;
  body: string;
  priority?: number;
  tags?: string;
  click?: string;
};

export async function publishNtfy(env: Env, message: NtfyMessage): Promise<Response> {
  if (!env.NTFY_TOPIC) throw new Error('NTFY_TOPIC is not configured');

  const headers: Record<string, string> = {
    Title: message.title,
    Priority: String(message.priority ?? 3),
    Tags: message.tags ?? 'test_tube',
  };
  if (message.click) headers.Click = message.click;
  if (env.NTFY_TOKEN) headers.Authorization = `Bearer ${env.NTFY_TOKEN}`;

  return fetch(`https://ntfy.sh/${encodeURIComponent(env.NTFY_TOPIC)}`, {
    method: 'POST',
    headers,
    body: message.body,
  });
}

/** Absolute app URL, or an empty string when neither APP_URL nor a request origin exists. */
export function appUrl(env: Env, request?: Request): string {
  return env.APP_URL || (request ? new URL(request.url).origin : '');
}
