# LazyLife — Personal JIIT Dashboard

**Status:** draft for review
**Date:** 2026-12-09
**Owner:** Rajdeep (single user)

---

## 1. What this is

A single-user, phone-first web app that pulls JIIT college Gmail, Google Classroom, and the JIIT student portal into one place, and **pushes an alert to the phone when something high-stakes arrives** — a registrar mail, an exam date, a deadline that is about to pass.

It is not a product. There is one user, one login, no sharing, no multi-tenancy.

## 2. Why

Two failures happened:

1. A registrar email almost got the owner removed from the college. It was sitting in an inbox full of noise.
2. Classroom assignments were missed because nothing surfaced them.

The pain is not "I can't find my email". It is **"something important arrived and I didn't notice until it was expensive."** Everything in this design serves that one sentence.

Secondary value: when the owner *does* open the app, mail and assignments should be sorted and browsable instead of a flat wall.

## 3. Goals

- G1. Never miss a high-stakes item. Every urgent item produces a phone notification within 10 minutes of being detectable.
- G2. One "Today" screen that answers: *what is due, what is urgent, am I in attendance trouble?*
- G3. Browsable sections: Mail, Classroom, Attendance, Exams, Settings.
- G4. Attendance tracking with "how many can I still miss" and "how many must I attend to recover".
- G5. Runs with the laptop off, for ₹0/month, with no card on file.
- G6. Survives partial failure: if the portal breaks, mail still works, and the app says so loudly.

## 4. Non-goals

- N1. Multi-user, accounts, sharing, or permissions.
- N2. Sending mail, submitting assignments, or writing anything back to Google/JIIT.
- N3. Native mobile app or app-store distribution.
- N4. Storing the college password. Ever.
- N5. WhatsApp delivery in v1 (see §12.3).
- N6. LLM classification in v1. Rules only. An LLM can be added later behind a flag.

## 5. Anti-goals

These are failures even if the software "works":

- A1. Missing an urgent item because a poller silently died.
- A2. Alert fatigue — so many notifications that the owner mutes the app.
- A3. Requiring a manual login more than roughly once a week.
- A4. College mail content leaving the single-tenant Cloudflare account — sent to ntfy, an LLM, or an analytics service. Storage in D1 is in scope and accepted; the line is third parties.
- A5. A build so large it never ships.

## 6. Success criteria

Measured over the first 4 weeks of use:

- S1. Zero urgent items discovered late by manual Gmail checking that the app did not already alert on.
- S2. Mail alert latency under 10 minutes, p95.
- S3. Attendance figures match the portal on 5 consecutive checks.
- S4. Owner opens the app on at least 14 of 28 days (it is useful, not just noisy).
- S5. Total cost ₹0 and no billing account attached.

## 7. Constraints

- C1. Free tier only: Cloudflare Workers Free, Cron, D1, static assets. No card.
- C2. 10 ms CPU per invocation, 128 MB memory, 5 cron triggers, 100k requests/day.
- C3. D1 free: 5 GB total, 500 MB per database, 100k rows written/day.
- C4. Portal is an unofficial internal API and can change without notice.
- C5. The owner is a beginner-to-intermediate coder: the codebase must stay small and readable.
- C6. Phone-first; Android.
- C7. The host must stay awake with the laptop off.

## 8. Decisions already made

| # | Decision | Reason |
|---|---|---|
| D1 | Cloudflare Workers, not a VM | Free forever, no card, no idle sleep, portal reachable on :6011 (verified from MRS colo) |
| D2 | PWA, not a native app | No store, no $99/yr, Android push is the same FCM pipe |
| D3 | ntfy as the alert channel | Free, own Android app, priority channels, action buttons, 250 msg/day |
| D4 | PWA Web Push is v2, not v1 | ntfy covers the "phone is closed" case on day one |
| D5 | Gmail is the backbone | Classroom notification emails flow through it, so one integration covers two features |
| D6 | Classroom API is optional | Owner confirmed Gmail fallback is acceptable |
| D7 | Portal is a best-effort, fail-loud module | Unofficial API; server-side login impossible (audience check), so manual capture only |
| D8 | No password storage | Non-negotiable |
| D9 | Port 6011 reached from Cloudflare | Probe returned 200 from Mumbai |

## 9. Architecture

One Cloudflare Worker serves the app and the API. Three cron triggers drive polling; the portal syncs on demand. One D1 database holds everything. One ntfy topic delivers alerts.

```
                    ┌──────────────────────────────┐
  phone (PWA) ─────►│  Worker: static assets + API │
                    └──────────┬───────────────────┘
                               │
        ┌──────────────────────┼───────────────────────┐
        │                      │                       │
   ┌────▼─────┐          ┌─────▼──────┐          ┌─────▼──────┐
   │  D1      │          │  Cron ×3   │          │  ntfy.sh   │
   │ (SQLite) │◄────────►│   jobs     │─────────►│  (push)    │
   └──────────┘          └─────┬──────┘          └────────────┘
                               │
              ┌────────────────┼────────────────┐
              │                │                │
        ┌─────▼─────┐   ┌──────▼──────┐  ┌──────▼──────┐
        │ Gmail API │   │Classroom API│  │ JIIT portal │
        │  (OAuth)  │   │  (OAuth)    │  │  (session)  │
        └───────────┘   └─────────────┘  └─────────────┘
```

### 9.1 Three cron triggers, one handler

The free plan allows 5 cron triggers; v1 uses three. The portal gets no cron — it cannot be polled (§11.3), so it syncs on demand.

```
*/10 * * * *   gmail
*/30 * * * *   classroom
30 2 * * *     digest        (08:00 IST)
```

One job per invocation keeps each run under the 10 ms CPU budget and removes the starvation trade-off between "Gmail every 10 minutes" and "everything else eventually". Network wait is free; parsing is not.

Cron expressions live in `wrangler.toml`. `sync_state` records what actually ran, for health only.

## 10. Data model (D1)

```
emails
  id TEXT PK, gmail_id TEXT UNIQUE, thread_id TEXT, from_addr TEXT,
  from_name TEXT, subject TEXT, snippet TEXT, received_at INTEGER,
  labels TEXT, category TEXT, is_urgent INTEGER, raw TEXT, fetched_at INTEGER

courses
  id TEXT PK, name TEXT, section TEXT, room TEXT, updated_at INTEGER

assignments
  id TEXT PK, external_id TEXT UNIQUE, course_id TEXT, course_name TEXT,
  title TEXT, description TEXT, due_at INTEGER, state TEXT,
  link TEXT, source TEXT ('api'|'gmail'), fetched_at INTEGER

attendance
  id TEXT PK, subject_code TEXT, subject_name TEXT, component TEXT,
  attended INTEGER, held INTEGER, pct REAL, captured_at INTEGER
  -- one row per subject/component per day; history is kept

exams
  id TEXT PK, external_id TEXT UNIQUE, course TEXT, exam_type TEXT,
  starts_at INTEGER, room TEXT, source TEXT, captured_at INTEGER

alerts
  id TEXT PK, dedupe_key TEXT UNIQUE, kind TEXT, title TEXT, body TEXT,
  link TEXT, priority INTEGER, created_at INTEGER, sent_at INTEGER,
  read_at INTEGER, error TEXT

sync_state
  job TEXT PK, last_run_at INTEGER, last_success_at INTEGER, status TEXT,
  error TEXT, consecutive_failures INTEGER

settings
  key TEXT PK, value TEXT
```

Notes:
- `alerts.dedupe_key` is what prevents double-notifying: `gmail:<id>`, `assignment:<id>:due48`, `attendance:<subject>:cross:<semester>`.
- `raw` holds the Gmail metadata payload so reclassification never needs a refetch.
- Attendance history enables "dropped 6 points this week" alerts, which a single snapshot cannot.
- No separate fees table. Fee deadlines are derived alerts (§13), not stored entities.

## 11. Modules

### 11.1 Gmail

- OAuth 2.0, offline access, scopes: `gmail.readonly`, `userinfo.email`.
- Cursor = `historyId` in `sync_state`, with a fallback to `after:<epoch>` if the history window expired.
- Fetch with `format=metadata` and `fields` limited to headers + snippet.
- **One exception:** messages from the Classroom notification senders are fetched with
  `format=full`, parsed for course/title/due date, and the body is discarded. Only the
  extracted fields and the snippet are stored. Path B (§11.2) cannot work without this.
- Classify on write (§13), not on read.
- Cap: 25 messages per run; if more are pending, the next run continues. Prevents CPU blowout.

### 11.2 Classroom

Two ingestion paths, same `assignments` table, `source` distinguishes them.

- **Path A — Classroom API** (preferred): scopes `classroom.courses.readonly`,
  `classroom.coursework.me.readonly`, `classroom.announcements.readonly`.
  Gives due dates, descriptions, submission state, and announcements.
- **Path B — Gmail notification emails** (guaranteed): parse
  `classroom-noreply@google.com` / `classroom.google.com` messages for course name,
  assignment title, and due date.

Path B has two limits the UI must respect:

1. **Submission state is unknown.** Rule 3 still fires, worded *"Due in 48h — submission
   not tracked"*. It never claims the work is unsubmitted.
2. **The due date may be missing.** If no date can be parsed, the assignment is stored
   with `due_at = NULL`, appears in the list, and produces no deadline alert.

Path A is attempted first. If the Classroom scope is denied or the API errors repeatedly,
the app degrades to Path B and shows a one-line banner: *"Classroom: using email source"*.
It never fails silently.

### 11.3 Portal

The risky module, isolated in `src/portal/` behind one interface:

```ts
interface PortalSession {
  token: string; username: string; tokendate: string;
  enrollmentno: string; instituteid: string
}
interface PortalClient {
  attendance(s: PortalSession): Promise<AttendanceRow[]>
  exams(s: PortalSession): Promise<ExamRow[]>
  timetable(s: PortalSession): Promise<TimetableRow[]>
}
```

Session acquisition is **manual sync**, because neither server-side login nor refresh works:

1. **`oauth-exchange` — tested and rejected.** The portal verifies the Google ID token's
   audience against JIIT's own OAuth client (`395311773821-...`). Google will not mint
   tokens for that client to anyone else, and our valid college-account ID token was
   refused with `Invalid Login Token`. There is no server-side login path.
2. **Password login — unavailable for students.** With Google login enabled, the portal
   hides the username/password form for Student accounts. Only the Parent flow offers it.
   A custom client would need the password plus a captcha, which D8 rules out.
3. **Refresh — broken for SSO.** `refreshTokenRequest` returns `msg: "Error"` while the
   token is valid and again after a 401. The SSO session died between 2.1h and 3.8h.
4. **Manual sync — the only path.** The owner opens the portal in a browser, logs in with
   Google, and taps a bookmarklet. It reads the session token from the tab and makes the
   attendance calls **there**, then posts only the responses to a secret Worker path. The
   Worker parses them, stores a snapshot in D1, and answers with the count.
   No password, no cookies (the API trusts the Bearer token alone; captured cookies were
   analytics only).
5. **`browser-host` remains out of scope.** It would break the all-serverless property.

The bookmarklet is viable because the portal page sets no CSP and the session is only
minutes old at sync time. The secret Worker path (like the ntfy topic) stops a stranger
from overwriting the stored snapshot. A sync that arrives with a dead token fails in the
tab, before anything is sent: "this portal session has expired".

**Cloudflare cannot reach the portal.** Port 6011 is outside Workers' egress allowlist
(`522`), so there is no server-side fetch to fall back on. The browser is not a convenience
here; it is the only place the calls can originate. Keeping the transport in the tab also
means the token never leaves it.

There is **no portal cron**. The attendance card shows "as of <date>", exact can-miss math
for that snapshot, and a stale reminder after 7 days. Alerts fire at sync time when a
subject has crossed the threshold; a chronic case gets the weekly reminder from the digest.

**Attendance aggregation.** S2 resolved the shape:

- `getstudentattendancedetail` returns one row per subject with `Lpercentage`,
  `Tpercentage`, and `LTpercantage`.
- `getstudentsubjectpersentage` returns every class for a subject/component with
  `present: Present|Absent`. Counting those records gives exact held/attended per
  component, including extra classes (the portal counts them too).
- `canMiss`/`mustAttend` use the L+T aggregate; alerts fire when the aggregate is below
  threshold **or** any single component is. A lab at 60% is a real problem even when
  theory carries the average.

**Exams.** The portal chain works (`getsemestercode-withstudentexamevents` →
`getstudentexamevents` → `getstudent-examschedule`), but v1 does not depend on it:
JIIT publishes the date sheet PDF publicly (`DS_End_TR_26_Odd_J62.pdf`) and
`examcell@mail.jiit.ac.in` mails the announcement. The portal exam view is enrichment
when a session happens to be alive, not an alert source.

**Parsing:** responses are captured as fixtures during S2 and parsed defensively
(`try/catch` per field, never throw on an unknown shape). Observed endpoints:
`getstudentInforegistrationforattendence`, `getstudentattendancedetail`,
`getstudentsubjectpersentage`, `getstudent-examschedule`,
`getsemestercode-withstudentexamevents`, `getstudentexamevents`.

### 11.4 Classifier

Deterministic rules in `src/classify/rules.ts`, editable from the Settings screen.

Sender rules (any match → `urgent`):
- addresses containing `registrar`, `dean`, `exam`, `academic`, `accounts`, `hod`
- the owner's department office

Keyword rules (subject or snippet, word-boundary, case-insensitive):
`detained`, `debarred`, `mandatory`, `last date`, `deadline`, `fee`, `fine`,
`exam`, `viva`, `attendance shortage`, `penalty`, `withheld`, `results`.

False-positive guards:
- ignore `noreply@` senders unless a sender rule matches
- ignore messages with `List-Unsubscribe` unless a keyword rule matches
- `test` only matches as a standalone word, never inside "latest"/"greatest"

Stored on the email row: `category` (`urgent`, `academic`, `admin`, `classroom`,
`newsletter`, `other`) and `is_urgent`.

### 11.5 Notifier

- One HTTP POST to `https://ntfy.sh/<topic>`.
- Priority mapping: urgent = 5 (pop-over + sound), high = 4, normal = 3.
- Payload is a **short label plus a deep link**, never mail content:
  `"Registrar mail — open app"` → `https://<worker>/mail/<id>`.
- Tags: `warning` for urgent, `email`/`books` otherwise.
- Action button: `Open` (view) + `Mark read` (HTTP action to the Worker with a signed token).
- Quiet hours 23:00–07:00 IST: non-urgent alerts queue to the 08:00 digest. Urgent bypasses.
- Hard cap: **20 notifications/day for priority ≤ 4. Priority 5 is exempt** — a registrar
  mail is never collapsed into a summary. If priority 5 exceeds 10/day, something is
  misclassified and `/api/health` reports it.

### 11.6 API and PWA

- `GET /api/today`, `/api/mail`, `/api/assignments`, `/api/attendance`, `/api/exams`,
  `/api/alerts`, `/api/settings`, `/api/health`.
- React + Vite, built to static assets, served by the same Worker.
- PWA: manifest, icons, a minimal service worker (install + cache shell). Web Push is v2.
- Attendance maths is server-side, so the UI does no arithmetic:
  `canMiss = floor(attended / t - held)`, `mustAttend = ceil((t*held - attended)/(1-t))`,
  `pct = attended/held`, `t` default 0.75.

### 11.7 Heartbeat

A poller that dies silently is the exact failure A1 forbids, and `sync_state` cannot report
its own absence. Each successful job pings an external dead-man's switch (healthchecks.io
free tier, one check per job, period = 2× interval). Missing pings trigger an email and an
ntfy webhook.

Cost: free, one outbound request per job. The Worker never relies on its own liveness.

## 12. Delivery

### 12.1 ntfy topic

Random 24+ character topic (`lazylife-<random>`), treated as a password. Free tier has no
topic reservation; the long name is the protection. Messages are cached on ntfy's servers
for a few hours, which is another reason the payload carries no mail content.

ntfy.sh's 250/day free quota is keyed to the publisher's IP for anonymous requests, and
Cloudflare Workers share egress IPs — the Worker gets `429 daily message quota reached` even
on a fresh topic. The Worker therefore publishes with a free ntfy.sh account access token
(`NTFY_TOKEN`), which moves the quota to `user:<id>` instead of the shared IP.

### 12.2 Escalation

- Urgent, unread after 30 min → one repeat at priority 5, then stop.
- Digest at 08:00 IST: new items, today's deadlines, worst attendance subject.
- Weekly Sunday summary: what was missed, what is coming.

### 12.3 WhatsApp

Rejected for v1. The official Cloud API needs a business portfolio, a number dedicated to
the API, approved templates, and per-message fees for business-initiated messages. The
unofficial route needs a long-running process and risks a ban. Revisit only if ntfy proves
insufficient in practice.

## 13. Alert rules (v1)

| # | Trigger | Priority | Dedupe |
|---|---|---|---|
| 1 | Mail from registrar/dean/exam cell/dept | 5 | `gmail:<id>` |
| 2 | Mail matching a high-stakes keyword | 5 | `gmail:<id>` |
| 3 | Assignment due < 48h (skipped if API says submitted) | 4 | `assignment:<id>:due48` |
| 4 | New coursework with exam/test/quiz/viva/important | 4 | `assignment:<id>:new` |
| 5 | Exam date/room published or changed | 5 | `exam:<id>:<hash>` |
| 6 | Attendance below threshold: any component or subject aggregate | 4 | `attendance:<subject>:cross:<semester>`, then `:week:<n>` |
| 7 | Attendance dropped ≥ 5 points in a week | 4 | `attendance:<subject>:drop:<week>` |
| 8 | Fee deadline < 7 days, parsed from fee mail | 4 | `fee:<id>` |

Notes:
- Rule 6 fires **once on crossing**, then a weekly reminder — not daily. A chronic 74% must
  not produce a 6 a.m. priority-5 notification every morning. Priority 4 because it is not
  same-day fatal.
- Rule 8 has no portal dependency in v1: it reads fee mail. If the portal exposes a fee
  summary in Phase 4, that becomes a second source; if neither yields a reliable date, the
  rule is dropped rather than guessed at.
- Rules live in the DB (`settings` + `rules` table) so they can change from the phone
  without a deploy.

## 14. Failure handling and risks

| # | Risk | Likelihood | Mitigation |
|---|---|---|---|
| R1 | College Workspace blocks third-party OAuth | Medium | Confirmed order: OAuth, then Apps Script bridge, then mail forwarding. Spike S1 decides. |
| R2 | Refresh token expires every 7 days (OAuth app in Testing) | Accepted | Owner accepted weekly re-consent. The app must detect `invalid_grant`, show a Reconnect action, and keep the heartbeat alarm. Production-unverified is optional polish, not a dependency. |
| R3 | Portal session lifetime is short | Certain | SSO session dies at 2–4h; refresh fails; student password login is hidden. Portal is manual-sync only, with a 7-day stale reminder. Accepted trade-off. |
| R4 | ~~D1 holds a portal token while a sync is in flight~~ **Resolved** | — | The token never leaves the browser: the bookmarklet runs the portal calls and posts only the responses. Cloudflare cannot reach port 6011 anyway (`522`). |
| R5 | 10 ms CPU exceeded while parsing | Medium | `fields` masks, 25-message cap, `wrangler tail` CPU checks in spike S4. Upgrade to $5 Workers if unavoidable. |
| R6 | ntfy topic leaks | Low | 24+ char random name, no content in payload, rotate on spam. |
| R7 | Portal API changes after a JIIT update | Certain eventually | Fail-loud module, fixtures, one-file parser, red banner. |
| R8 | Alert fatigue | Medium | 20/day cap, quiet hours, dedupe, weekly digest instead of per-item noise. |
| R9 | The heartbeat service is itself a dependency | Low | healthchecks.io is free and stable; `/api/health` also gives a one-tap manual check. |

### Spikes (week 1, before any product code)

- **S1 — Google OAuth on the college account.** **PASSED.** All five scopes granted, no
  admin block, refresh token issued, unattended refresh works, Gmail and Classroom return
  real data.
- **S2 — Portal session.** **DONE (manual sync).** Server-side login is impossible (audience
  check); student password login is hidden; SSO refresh fails; session dies at 2–4h.
  Attendance and exam shapes are known and fixtures captured. The portal is manual-sync
  only, with no cron.
- **S3 — ntfy.** **PASSED.** Priority 5 pop-over and FCM delivery with the app closed.
- **S4 — Cron CPU.** Run a real Gmail poll in a cron, read `wrangler tail` CPU time.

Spikes are throwaway. Keeping any of their code is a new request.

## 15. Auth and privacy

- The app is gated by **Google Sign-In** using the same OAuth client as Gmail, restricted to
  the owner's college email (`ALLOWED_EMAIL`). The session is an HMAC-signed, HttpOnly cookie
  (30 days, `SESSION_SECRET`). No password, no card, no extra identity provider.
- **Cloudflare Access was rejected**: Zero Trust now requires a payment method even on the free
  plan, which breaks the no-card constraint. The Google gate is the replacement.
- `/auth/*`, `/oauth/*` and `/hook/*` are public because a machine or Google, not the owner,
  calls them. `/hook/*` also requires its own secret. Every other path, and every `/api/*`
  route except `/api/health`, requires the session.
- OAuth refresh tokens live in D1 (`oauth` table), reachable only by the Worker.
- The portal session token stays in the owner's browser; the Worker only receives the
  attendance responses. Only the resulting attendance/exam snapshot is stored.
- No mail content is sent to ntfy. The only content leaving the Cloudflare account is the
  alert headline and a link.
- Portal credentials are never stored; the session token is minutes old and discarded after use.

## 16. Build phases

- **Phase 0 — Spikes.** S1–S4. Gate: a written note on what worked.
- **Phase 1 — Shell.** Worker + D1 + PWA shell + Google Sign-In gate + `/api/health` + ntfy test + heartbeat.
- **Phase 2 — Mail.** OAuth, Gmail poll, classifier, Mail section, urgent alerts.
- **Phase 3 — Classroom.** API path, then Gmail fallback, assignments list, deadline alerts.
- **Phase 4 — Portal (manual sync).** Bookmarklet capture, attendance snapshot + can-miss math, stale reminder, exam enrichment. No cron, no fail-loud background job.
- **Phase 5 — Polish.** Digests, weekly summary, settings screen, PWA install prompt.
- **Phase 6 (optional).** Web Push, R2 file archiving, LLM reclassification.

Each phase ships something usable. Phase 2 alone already solves the original failure.

## 17. UI

**Today** (default): urgent/unread strip, next 7 days of deadlines, worst attendance
subject with can-miss count, exam countdown.

**Mail**: sorted by category tabs (Urgent / Academic / Admin / Classroom / All), sender
and subject, tap to read a stored snippet, "open in Gmail" link.

**Classroom**: grouped by course, due-date sorted, overdue in red, submitted state when the
API path is active, "submission not tracked" when it is not.

**Attendance**: per-subject cards with percentage bar, can-miss and must-attend numbers,
7-day trend sparkline.

**Exams**: date/time/room list with countdown.

**Settings**: keyword list, thresholds, quiet hours, ntfy topic, connection status for each
source.

## 18. Calls I made for you

These are my decisions, not yours. Say if any is wrong.

1. **Google Sign-In with the existing OAuth client**, not Cloudflare Access (Zero Trust now
   requires a card) and not a custom password. The login also stores the Gmail/Classroom
   refresh token.
2. **Three cron triggers, one handler** — the free plan allows five; the portal is on-demand.
3. **25 messages per Gmail run**, continuing next run if more are pending.
4. **Classroom senders are fetched as full bodies**, parsed, then discarded. Everything
   else stays metadata-only.
5. **Rules engine, no LLM** in v1.
6. **ntfy payloads contain no mail content**, only a label and a link.
7. **Priority 5 is exempt from the daily cap.** Urgent is never summarised away.
8. **Attendance alerts fire on crossing, then weekly** — not daily.
9. **Subject attendance = sum(attended)/sum(held)** across components; alert on any
   component below threshold. If only percentages exist, show `—` for can-miss.
10. **Portal is manual-sync only**, no VM and no password storage. Attendance is exact at sync time, not continuously monitored.
11. **Attendance threshold 0.75**, configurable per component.
12. **Fee rule reads mail** in v1; portal fee summary is phase 4.
13. **20 alerts/day cap** applies to priority ≤ 4 only.
14. **Phases 1–2 are the real MVP**; portal is phase 4.
15. **Weekly Gmail re-consent is acceptable**, so the OAuth path does not depend on getting the app
    verified or on production-unverified working. A Reconnect flow is part of Phase 2.
