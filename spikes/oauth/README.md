# S1: does the college account allow a third-party Google app?

Throwaway spike. Nothing here ships.

## Google Cloud setup

1. Open https://console.cloud.google.com and sign in with a **personal** Gmail, not the college one.
2. Create a project named `lazylife-spike`. No billing account.
3. APIs & Services -> Library: enable **Gmail API** and **Google Classroom API**.
4. OAuth consent screen (may appear as **Google Auth Platform**):
   - User type: **External**
   - App name: `LazyLife`, support email and developer email: your own
   - If there is a Data Access page, add these scopes:
     - `https://www.googleapis.com/auth/gmail.readonly`
     - `https://www.googleapis.com/auth/classroom.courses.readonly`
     - `https://www.googleapis.com/auth/classroom.coursework.me.readonly`
     - `https://www.googleapis.com/auth/classroom.announcements.readonly`
     - `https://www.googleapis.com/auth/classroom.student-submissions.me.readonly`
   - Audience -> Test users: add your **college email**.
5. Credentials -> Create credentials -> OAuth client ID:
   - Type: **Web application**
   - Name: `LazyLife local`
   - Authorized redirect URI: `http://localhost:8788/callback`
6. Copy the client ID and secret into `.env` (copy `.env.example` first). Never paste the secret in chat.

## Run

```
node spikes/oauth/index.mjs
```

Sign in with the **college account** when the browser opens.

Then test refresh without the browser:

```
node spikes/oauth/index.mjs --refresh
```

## What a pass looks like

- Consent screen completes, no "Access blocked" message.
- `Refresh token issued: YES`.
- Gmail profile prints the college address.
- Classroom prints at least one course, one coursework item, and a submission state.

## What a fail looks like

- `admin_policy_enforced`, or an "Access blocked" page: the college blocks the app. Go to the Apps Script fallback.
- `invalid_scope` or a missing refresh token: scope policy problem.
- Gmail works but Classroom 403s: keep Gmail, use the email fallback for Classroom.
