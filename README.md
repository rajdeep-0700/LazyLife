# LazyLife

One person's JIIT dashboard. Gmail, Classroom, attendance, and exams in one phone-first PWA,
with push alerts for the things that actually hurt to miss.

Design and research live in `docs/superpowers/specs/2026-12-09-lazylife-design.md`.

## Local development

Two processes, two terminals:

```sh
npm run dev:worker     # Worker + D1 on http://127.0.0.1:8787
npm run dev:ui         # Vite on http://localhost:5173, proxies /api to the Worker
```

First run only:

```sh
npm run db:local       # create local tables and seed settings
```

Open http://localhost:8787/login (the Worker serves the built UI; run `npm run build` first).
Use `localhost`, not `127.0.0.1`, so the local OAuth redirect matches the Google client.
The Today screen should show a green **Live** pill once the Worker answers `/api/health`.

### Local secrets

Create `.dev.vars` (gitignored):

```
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
ALLOWED_EMAIL=2608030002@mail.jiit.ac.in
SESSION_SECRET=<32 random bytes, base64url>
NTFY_TOPIC=lazylife-<random>
NTFY_TOKEN=tk_...
```

`SESSION_SECRET` signs the session cookie; generate it once and keep it stable. `NTFY_TOKEN` is
optional locally (anonymous ntfy publishing works from a home IP) but required in production:
Cloudflare Workers share egress IPs, so ntfy.sh's per-IP free quota is usually already exhausted.
An ntfy account moves the quota to the account. `APP_URL` and `HEALTHCHECK_URL` are optional.
Without `NTFY_TOPIC`, `/api/ntfy-test` returns 400 and the Settings button stays disabled.

### Auth

There is no password. `/login` sends you to Google, and only `ALLOWED_EMAIL` is accepted. The
callback stores the Gmail/Classroom refresh token in D1 and sets an HMAC-signed, HttpOnly
session cookie for 30 days. Cloudflare Access is not used: Zero Trust now requires a payment
method even on the free plan.

The Google client stays in **Testing** mode, so Google expires its refresh token after 7 days.
The Worker detects `invalid_grant`, the Mail screen shows a Reconnect banner, and
`/auth/login?reconnect=1` forces a fresh consent and refresh token. Weekly reconnection is the
accepted trade-off; publishing with restricted Gmail scopes would require a security assessment.
The login flow also forces consent when the stored grant is missing any scope the Worker asks
for, so scopes added in a later phase are picked up by the same Reconnect action.

Add both redirect URIs to the Google OAuth client (Web application):

- `https://lazylife.rajdeepchanda07.workers.dev/auth/callback`
- `http://localhost:8787/auth/callback` (local only)

### Useful checks

```sh
npm run typecheck
npm run test
npm run build
curl http://127.0.0.1:8787/api/health
curl -i http://127.0.0.1:8787/          # 302 to /login when signed out
```

Trigger a cron locally while `dev:worker` runs:

```sh
curl "http://127.0.0.1:8787/cdn-cgi/local/scheduled?cron=%2A%2F10%20%2A%20%2A%20%2A%20%2A"
```

The `cron` query parameter matters: without it the job is recorded as `unknown`.

## Deploy (Cloudflare Workers, free plan)

1. `npx wrangler login`
2. `npx wrangler d1 create lazylife` — copy the `database_id` into `wrangler.jsonc`.
3. `npx wrangler d1 execute lazylife --remote --file=db/schema.sql`
4. Set the Worker secrets: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ALLOWED_EMAIL`,
   `SESSION_SECRET`, `NTFY_TOPIC`, `NTFY_TOKEN`, and optionally `APP_URL`.
5. Add the production redirect URI to the Google OAuth client (see **Auth** above).
6. `npm run deploy`
7. Open `https://<worker>.<subdomain>.workers.dev/login` and sign in with the college account.

## Cron schedule

| Cron          | Job       | Purpose                                  |
| ------------- | --------- | ---------------------------------------- |
| `*/10 * * * *` | `gmail`   | Poll Gmail, classify, alert on high stakes |
| `*/30 * * * *` | `classroom` | Poll Classroom coursework, alert on deadlines |
| `30 2 * * *`  | `digest`  | 08:00 IST daily digest                   |

The Worker runs on UTC; `30 2 * * *` is 08:00 Asia/Kolkata.

## Phase 1 status

- [x] Worker + Vite/React PWA shell
- [x] D1 schema applied locally and remotely
- [x] `/api/health` with DB check, SPA fallback, security headers
- [x] Google Sign-In gate, signed session cookie, 401 for unauthenticated API calls
- [x] ntfy test endpoint (token auth supported)
- [x] Cron handler writes `sync_state` locally
- [x] `wrangler login`, remote D1, first deploy
- [x] ntfy account token in production
- [x] Google redirect URI + first sign-in
- [ ] Deployed ntfy + heartbeat smoke test
- [ ] S4 cron CPU measurement (`wrangler tail`)

## Phase 2 status

- [x] Gmail poll in the `*/10` cron: 14-day first backfill, 10 messages per run (free-plan subrequest headroom), cursor continues next run
- [x] Rules classifier (`src/classify/rules.ts`): registrar/dean/exam/accounts/HOD senders and high-stakes keywords
- [x] False-positive guards: sender rules only apply to JIIT domains, so `no-reply@accounts.google.com` is not urgent
- [x] Priority-5 ntfy alert per urgent mail, deduped by `gmail:<id>`, retried if delivery fails
- [x] `invalid_grant` detected, stored, and surfaced as a Reconnect action (Testing-mode tokens expire weekly)
- [x] `/api/mail`, `/api/alerts`, `/api/sync/gmail`
- [x] Mail screen with filters, Today urgent block, Settings sync status
- [x] Classroom assignments (Phase 3)
- [ ] Attendance and exams (Phase 4)
- [ ] Daily digest (Phase 5)

## Phase 3 status

- [x] Classroom API client: active courses, published coursework, submission states
- [x] `courses` and `assignments` upsert with `source='api'`; date-only due dates become 23:59 IST
- [x] `*/30` classroom cron with partial-failure status and `invalid_grant` reconnect detection
- [x] `GET /api/assignments`, `POST /api/sync/classroom`
- [x] Priority-4 alerts for new exam/test/quiz/viva/important coursework and work due within 48h
- [x] Classroom screen grouped by course, overdue in red, submission state, undated items collapsed
- [x] Today next-7-days deadlines and Settings Classroom sync status
- [x] Unit tests for due-time conversion and alert selection (`npm test`)
- [x] Gmail notification fallback (Path B): parses `New assignment` / `Due tomorrow` mail into the same `classroom:<id>` rows, stage-2 body fetch only for Classroom assignment senders
- [x] Gmail rows never overwrite API rows (`WHERE assignments.source='gmail'`); API sync reclaims them with real submission state
- [x] Email-sourced items show "Submission not tracked" and are never styled as red overdue
- [x] Shared assignment alert helper so API and email sources use the same dedupe keys and "(submission not tracked)" wording
- [x] Production classroom cron CPU measured: 22 ms CPU / 8.4 s wall at 10 courses, 90 coursework
