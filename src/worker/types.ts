export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  APP_NAME: string;
  TIMEZONE: string;
  APP_URL?: string;
  NTFY_TOPIC?: string;
  NTFY_TOKEN?: string;
  HEALTHCHECK_URL?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  ALLOWED_EMAIL?: string;
  SESSION_SECRET?: string;
  PORTAL_HOOK_SECRET?: string;
}

export type Session = {
  email: string;
  exp: number;
};

export type GoogleTokens = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
};

export type GoogleUser = {
  email?: string;
  verified_email?: boolean;
};
