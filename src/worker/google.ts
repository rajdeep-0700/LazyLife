import type { Env } from './types';

export type AccessTokenResult =
  | { ok: true; token: string }
  | { ok: false; reason: 'no_token' | 'invalid_grant' | 'error'; detail: string };

/**
 * Refresh the Gmail/Classroom access token from the refresh token stored in D1.
 * `invalid_grant` means the owner must re-consent; every other failure is transient.
 */
export async function getGoogleAccessToken(
  env: Env,
  now = Date.now()
): Promise<AccessTokenResult> {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    return { ok: false, reason: 'no_token', detail: 'Google client credentials are not configured' };
  }

  const row = await env.DB.prepare(
    'SELECT refresh_token FROM oauth WHERE provider = ?'
  )
    .bind('google')
    .first<{ refresh_token: string | null }>();

  if (!row?.refresh_token) {
    return { ok: false, reason: 'no_token', detail: 'No refresh token; sign in again' };
  }

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: row.refresh_token,
      grant_type: 'refresh_token',
    }),
  });

  const body = (await response.json()) as {
    access_token?: string;
    error?: string;
    error_description?: string;
  };

  if (!response.ok || !body.access_token) {
    const reason = body.error === 'invalid_grant' ? 'invalid_grant' : 'error';
    const detail = body.error_description ?? body.error ?? `HTTP ${response.status}`;
    await env.DB.prepare(
      'UPDATE oauth SET last_error = ?, updated_at = ? WHERE provider = ?'
    )
      .bind(`${body.error ?? reason}: ${detail}`.slice(0, 300), now, 'google')
      .run();
    return { ok: false, reason, detail };
  }

  await env.DB.prepare(
    'UPDATE oauth SET last_error = NULL, updated_at = ? WHERE provider = ?'
  )
    .bind(now, 'google')
    .run();

  return { ok: true, token: body.access_token };
}
