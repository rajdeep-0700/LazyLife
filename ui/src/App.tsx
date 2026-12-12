import { useEffect, useState, type ReactNode } from 'react';

type Screen = 'today' | 'mail' | 'classroom' | 'attendance' | 'exams' | 'settings';

type Health = {
  ok: boolean;
  service: string;
  version: string;
  time: string;
  checks: { db: string };
  config: { auth: boolean; ntfy: boolean; ntfyAuth: boolean; appUrl: boolean; heartbeat: boolean };
};

type Session = {
  ok: boolean;
  email: string;
};

type MailItem = {
  id: string;
  from_addr: string;
  from_name: string | null;
  subject: string | null;
  snippet: string | null;
  received_at: number;
  category: string;
  is_urgent: number;
};

type MailSync = {
  status: string;
  last_run_at: number | null;
  last_success_at: number | null;
  error: string | null;
};

type MailData = {
  loading: boolean;
  error: string | null;
  items: MailItem[];
  sync: MailSync | null;
  reconnect: boolean;
};

type AssignmentItem = {
  id: string;
  external_id: string;
  course_id: string | null;
  course_name: string | null;
  title: string;
  due_at: number | null;
  state: string | null;
  link: string | null;
  source: 'api' | 'gmail';
  fetched_at: number;
};

type AssignmentData = {
  loading: boolean;
  error: string | null;
  items: AssignmentItem[];
  sync: MailSync | null;
  reconnect: boolean;
};

type AttendanceComponent = {
  component: string;
  attended: number;
  held: number;
  pct: number | null;
};

type AttendanceWeakComponent = {
  component: string;
  pct: number | null;
  mustAttend: number;
};

type AttendanceSubject = {
  code: string;
  name: string;
  aggregateLabel: string;
  attended: number;
  held: number;
  pct: number | null;
  canMiss: number;
  mustAttend: number;
  below: boolean;
  weak: AttendanceWeakComponent[];
  components: AttendanceComponent[];
};

type AttendanceSemester = {
  code: string;
  capturedAt: number | null;
};

type AttendanceData = {
  loading: boolean;
  error: string | null;
  capturedAt: number | null;
  threshold: number;
  semester: string | null;
  semesters: AttendanceSemester[];
  subjects: AttendanceSubject[];
  sync: MailSync | null;
};

type IconName =
  | 'home'
  | 'mail'
  | 'book'
  | 'chart'
  | 'calendar'
  | 'settings'
  | 'arrow'
  | 'link'
  | 'check';

const SCREENS: readonly Screen[] = [
  'today',
  'mail',
  'classroom',
  'attendance',
  'exams',
  'settings',
];

const NAV = [
  { id: 'today', label: 'Today', icon: 'home' },
  { id: 'mail', label: 'Mail', icon: 'mail' },
  { id: 'classroom', label: 'Class', icon: 'book' },
  { id: 'attendance', label: 'Attend', icon: 'chart' },
  { id: 'exams', label: 'Exams', icon: 'calendar' },
] as const satisfies readonly { id: Screen; label: string; icon: IconName }[];

function screenFromHash(hash: string): Screen {
  const value = hash.replace(/^#\/?/, '');
  return SCREENS.includes(value as Screen) ? (value as Screen) : 'today';
}

const CATEGORY_LABELS: Record<string, string> = {
  urgent: 'Urgent',
  academic: 'Academic',
  admin: 'Admin',
  classroom: 'Classroom',
  newsletter: 'Newsletter',
  other: 'Other',
};

function timeAgo(timestamp: number): string {
  const minutes = Math.max(0, Math.round((Date.now() - timestamp) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' }).format(timestamp);
}

/** 0.7495 -> "74.9%", 0.75 -> "75%". Null means no classes held yet. */
function formatPct(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return '—';
  const value = pct * 100;
  return Number.isInteger(value) ? `${value}%` : `${value.toFixed(1)}%`;
}

function asOf(timestamp: number): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST,
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(timestamp);
}

/** `2026ODDSEM` -> `2026 Odd semester`; unknown codes are shown verbatim. */
function semesterLabel(code: string): string {
  const match = /^(\d{4})(ODD|EVEN)SEM$/i.exec(code);
  if (!match) return code;
  return `${match[1]} ${match[2].toUpperCase() === 'ODD' ? 'Odd' : 'Even'} semester`;
}

function senderLabel(item: MailItem): string {
  return item.from_name || item.from_addr;
}

function isHighStakes(item: MailItem): boolean {
  return item.is_urgent === 1 || item.category === 'urgent';
}

const IST = 'Asia/Kolkata';
const dayFormat = new Intl.DateTimeFormat('en-IN', {
  timeZone: IST,
  day: 'numeric',
  month: 'short',
});
const dueFormat = new Intl.DateTimeFormat('en-IN', {
  timeZone: IST,
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

function isDone(state: string | null): boolean {
  return state === 'TURNED_IN' || state === 'RETURNED';
}

function dueMeta(
  dueAt: number | null,
  done = false
): { text: string; tone: 'danger' | 'warn' | 'muted' } {
  if (dueAt === null) return { text: 'No due date', tone: 'muted' };
  const diff = dueAt - Date.now();
  if (diff < 0) {
    if (done) return { text: `Was due ${dayFormat.format(dueAt)}`, tone: 'muted' };
    return { text: `Overdue · ${dayFormat.format(dueAt)}`, tone: 'danger' };
  }
  if (diff < 60 * 60 * 1000) {
    return { text: `Due in ${Math.max(1, Math.ceil(diff / 60000))} min`, tone: 'warn' };
  }
  if (diff < 48 * 60 * 60 * 1000) {
    return { text: `Due in ${Math.ceil(diff / (60 * 60 * 1000))}h`, tone: 'warn' };
  }
  return { text: `Due ${dueFormat.format(dueAt)}`, tone: 'muted' };
}

function submissionMeta(item: AssignmentItem): {
  text: string;
  tone: 'ok' | 'warn' | 'muted';
} {
  switch (item.state) {
    case 'TURNED_IN':
      return { text: 'Submitted', tone: 'ok' };
    case 'RETURNED':
      return { text: 'Returned', tone: 'ok' };
    case 'NEW':
    case 'CREATED':
      return { text: 'Not submitted', tone: 'warn' };
    case 'RECLAIMED_BY_STUDENT':
      return { text: 'Reclaimed', tone: 'warn' };
    default:
      return { text: 'Submission not tracked', tone: 'muted' };
  }
}

function nextDeadlines(items: AssignmentItem[]): AssignmentItem[] {
  const now = Date.now();
  const week = 7 * 24 * 60 * 60 * 1000;
  return items
    .filter(
      (item) =>
        item.due_at !== null && item.due_at > now && item.due_at <= now + week && !isDone(item.state)
    )
    .sort((a, b) => (a.due_at ?? 0) - (b.due_at ?? 0));
}

function Icon({ name, size = 22 }: { name: IconName; size?: number }): ReactNode {
  const paths: Record<IconName, ReactNode> = {
    home: (
      <>
        <path d="M3.5 10.5 12 3.5l8.5 7" />
        <path d="M5.5 9.5V20.5h13V9.5" />
      </>
    ),
    mail: (
      <>
        <rect x="3" y="5.5" width="18" height="13" rx="2.5" />
        <path d="m4 7 8 6 8-6" />
      </>
    ),
    book: (
      <>
        <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v18H6.5A2.5 2.5 0 0 1 4 18.5z" />
        <path d="M8 3v18" />
      </>
    ),
    chart: (
      <>
        <path d="M4 20V4" />
        <path d="M4 20h16" />
        <path d="M8 16v-4" />
        <path d="M13 16V8" />
        <path d="M18 16v-6" />
      </>
    ),
    calendar: (
      <>
        <rect x="3.5" y="5" width="17" height="15" rx="2.5" />
        <path d="M8 3v4M16 3v4M3.5 10h17" />
      </>
    ),
    settings: (
      <>
        <path d="M4 7h10M18 7h2M4 12h2M10 12h10M4 17h10M18 17h2" />
        <circle cx="16" cy="7" r="2" />
        <circle cx="8" cy="12" r="2" />
        <circle cx="16" cy="17" r="2" />
      </>
    ),
    arrow: <path d="m9 6 6 6-6 6" />,
    link: (
      <>
        <path d="M14 4h6v6" />
        <path d="M20 4 10 14" />
        <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
      </>
    ),
    check: <path d="m4 12 5 5L20 6" />,
  };

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

function ScreenHead({ title }: { title: string }): ReactNode {
  return (
    <header className="screen-head">
      <h1>{title}</h1>
    </header>
  );
}

function Empty({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: ReactNode;
}): ReactNode {
  return (
    <div className="card empty">
      <h2>{title}</h2>
      <p>{body}</p>
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

function StatusCard({
  health,
  error,
  onRetry,
}: {
  health: Health | null;
  error: string | null;
  onRetry: () => void;
}): ReactNode {
  if (error) {
    return (
      <div className="status-card card status-card--error">
        <div>
          <span className="pill pill--danger">
            <span className="dot" /> API unreachable
          </span>
          <p className="status-text">The shell loaded, but the Worker did not answer.</p>
        </div>
        <button type="button" className="btn btn--ghost" onClick={onRetry}>
          Retry
        </button>
      </div>
    );
  }

  if (!health) {
    return (
      <div className="status-card card">
        <span className="pill pill--muted">
          <span className="dot dot--pulse" /> Checking
        </span>
        <p className="status-text">Looking for the API and database.</p>
      </div>
    );
  }

  return (
    <div className={`status-card card ${health.ok ? '' : 'status-card--error'}`}>
      <span className={`pill ${health.ok ? '' : 'pill--danger'}`}>
        <span className="dot" /> {health.ok ? 'Live' : 'Degraded'}
      </span>
      <p className="status-text">
        {health.ok ? 'Database reachable' : 'Database unreachable'} · v{health.version}
      </p>
    </div>
  );
}

function SectionCard({
  icon,
  title,
  detail,
  meta,
  onClick,
}: {
  icon: IconName;
  title: string;
  detail: string;
  meta: string;
  onClick: () => void;
}): ReactNode {
  return (
    <button type="button" className="section-card card" onClick={onClick}>
      <span className="icon-tile">
        <Icon name={icon} />
      </span>
      <span className="section-copy">
        <span className="section-title">{title}</span>
        <span className="section-detail">{detail}</span>
      </span>
      <span className="section-meta">
        {meta}
        <Icon name="arrow" size={18} />
      </span>
    </button>
  );
}

function Row({
  label,
  value,
  tone = 'muted',
}: {
  label: string;
  value: string;
  tone?: 'ok' | 'muted' | 'warn';
}): ReactNode {
  return (
    <div className="row">
      <span className="row-label">{label}</span>
      <span className={`row-value row-value--${tone}`}>{value}</span>
    </div>
  );
}

function Today({
  health,
  healthError,
  retry,
  go,
  mail,
  assignments,
  attendance,
}: {
  health: Health | null;
  healthError: string | null;
  retry: () => void;
  go: (screen: Screen) => void;
  mail: MailData;
  assignments: AssignmentData;
  attendance: AttendanceData;
}): ReactNode {
  const now = new Date();
  const dateLabel = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(now);
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      hour12: false,
    }).format(now)
  );
  const greeting = hour < 12 ? 'Good morning.' : hour < 17 ? 'Good afternoon.' : 'Good evening.';
  const urgent = mail.items.filter(isHighStakes);
  const mailDetail =
    mail.loading && mail.items.length === 0
      ? 'Checking Gmail…'
      : mail.reconnect
        ? 'Reconnect needed.'
        : mail.error
          ? 'Could not load mail.'
          : mail.items.length > 0
            ? `${mail.items.length} recent · ${urgent.length} urgent`
            : 'No mail yet.';
  const deadlines = nextDeadlines(assignments.items);
  const classroomDetail =
    assignments.loading && assignments.items.length === 0
      ? 'Checking Classroom…'
      : assignments.reconnect
        ? 'Reconnect needed.'
        : assignments.error || assignments.sync?.status === 'error'
          ? 'Could not load assignments.'
          : deadlines.length > 0
            ? `${deadlines.length} due this week`
            : assignments.items.length > 0
              ? 'Nothing due this week.'
              : 'No assignments yet.';

  const worst = attendance.subjects[0] ?? null;
  const belowCount = attendance.subjects.filter((subject) => subject.mustAttend > 0).length;
  const atRiskCount = attendance.subjects.filter(
    (subject) => subject.mustAttend === 0 && subject.weak.length > 0
  ).length;
  const attendanceDetail =
    attendance.loading && attendance.capturedAt === null
      ? 'Loading portal snapshot…'
      : attendance.error
        ? 'Could not load attendance.'
        : attendance.capturedAt === null
          ? 'Sync once from a portal tab.'
          : worst
            ? `${worst.name} ${formatPct(worst.pct)}${
                worst.below
                  ? worst.mustAttend > 0
                    ? ` · attend ${worst.mustAttend} in a row`
                    : worst.weak.length > 0
                      ? ` · ${worst.weak.map((weak) => weak.component).join(' & ')} low`
                      : ' · below threshold'
                  : ` · can miss ${worst.canMiss}`
              }`
            : 'No classes recorded yet.';
  const attendanceMeta =
    belowCount > 0
      ? `${belowCount} below`
      : atRiskCount > 0
        ? `${atRiskCount} at risk`
        : attendance.capturedAt === null
          ? 'Open'
          : 'OK';

  return (
    <section className="screen">
      <p className="eyebrow">{dateLabel}</p>
      <h1 className="hero-title">{greeting}</h1>

      <StatusCard health={health} error={healthError} onRetry={retry} />

      {urgent.length > 0 ? (
        <div className="stack urgent-stack">
          <div className="urgent-head">
            <span className="pill pill--danger">
              <span className="dot" /> Needs attention
            </span>
            <span className="urgent-count">{urgent.length}</span>
          </div>
          {urgent.slice(0, 3).map((item) => (
            <button
              key={item.id}
              type="button"
              className="urgent-item card"
              onClick={() => go('mail')}
            >
              <span className="urgent-sender">{senderLabel(item)}</span>
              <span className="urgent-subject">{item.subject || '(no subject)'}</span>
              <span className="urgent-time">{timeAgo(item.received_at)}</span>
            </button>
          ))}
        </div>
      ) : null}

      {deadlines.length > 0 ? (
        <div className="stack deadline-stack">
          <div className="urgent-head">
            <span className="pill pill--warn">
              <span className="dot" /> Due this week
            </span>
            <span className="urgent-count">{deadlines.length}</span>
          </div>
          {deadlines.slice(0, 3).map((item) => {
            const due = dueMeta(item.due_at);
            return (
              <button
                key={item.id}
                type="button"
                className="deadline-item card"
                onClick={() => go('classroom')}
              >
                <span className="deadline-course">{item.course_name ?? 'Classroom'}</span>
                <span className="deadline-title">{item.title}</span>
                <span className={`deadline-due deadline-due--${due.tone}`}>{due.text}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="stack">
        <SectionCard
          icon="mail"
          title="Mail"
          detail={mailDetail}
          meta="Open"
          onClick={() => go('mail')}
        />
        <SectionCard
          icon="book"
          title="Classroom"
          detail={classroomDetail}
          meta={deadlines.length > 0 ? `${deadlines.length} due` : 'Open'}
          onClick={() => go('classroom')}
        />
        <SectionCard
          icon="chart"
          title="Attendance"
          detail={attendanceDetail}
          meta={attendanceMeta}
          onClick={() => go('attendance')}
        />
        <SectionCard
          icon="calendar"
          title="Exams"
          detail="Watching JIIT date sheets and examcell mail."
          meta="Later"
          onClick={() => go('exams')}
        />
      </div>

      <div className="card setup">
        <div className="setup-head">
          <span className="pill">Phase 4</span>
          <span className="setup-step">4 of 6</span>
        </div>
        <p className="setup-title">Mail, classwork, and attendance.</p>
        <p className="setup-copy">
          Gmail is polled every ten minutes and Classroom every thirty. Attendance comes from one
          manual portal sync, because the portal session dies in hours and cannot be refreshed.
        </p>
        <div className="progress" aria-hidden="true">
          <span className="progress-fill progress-fill--p4" />
        </div>
      </div>
    </section>
  );
}

function Mail({
  mail,
  onSync,
  syncing,
}: {
  mail: MailData;
  onSync: () => void;
  syncing: boolean;
}): ReactNode {
  const [filter, setFilter] = useState<'all' | 'urgent' | 'academic' | 'classroom' | 'other'>(
    'all'
  );

  const visible = mail.items.filter((item) => {
    if (filter === 'all') return true;
    if (filter === 'urgent') return isHighStakes(item);
    if (filter === 'academic') return item.category === 'academic';
    if (filter === 'classroom') return item.category === 'classroom';
    return !['urgent', 'academic', 'classroom'].includes(item.category);
  });

  return (
    <section className="screen">
      <ScreenHead title="Mail" />

      {mail.reconnect ? (
        <div className="banner banner--warn">
          <div>
            <p className="banner-title">Gmail needs reconnecting.</p>
            <p className="banner-copy">
              Google's token expires weekly while the app is unverified. One tap fixes it.
            </p>
          </div>
          <a className="btn btn--ghost" href="/auth/login?reconnect=1">
            Reconnect
          </a>
        </div>
      ) : null}

      <div className="sync-bar card">
        <div className="sync-copy">
          <span className={`pill ${mail.sync?.status === 'ok' ? '' : 'pill--muted'}`}>
            <span className="dot" />{' '}
            {mail.sync?.status === 'ok' ? 'Synced' : mail.sync ? mail.sync.status : 'Waiting'}
          </span>
          <span className="sync-text">
            {mail.sync?.last_run_at ? `Checked ${timeAgo(mail.sync.last_run_at)}` : 'Not checked yet'}
            {mail.items.length > 0 ? ` · ${mail.items.length} stored` : ''}
          </span>
        </div>
        <button type="button" className="btn btn--ghost" onClick={onSync} disabled={syncing}>
          {syncing ? 'Checking…' : 'Check now'}
        </button>
      </div>

      {mail.error ? <p className="hint hint--warn">{mail.error}</p> : null}

      {mail.loading && mail.items.length === 0 ? (
        <div className="card">
          <p className="card-copy">Loading mail…</p>
        </div>
      ) : null}

      {!mail.loading && !mail.error && mail.items.length === 0 ? (
        <Empty
          title="No mail yet"
          body="The Worker polls Gmail every ten minutes. If this stays empty, run a manual check above or reconnect Gmail."
        />
      ) : null}

      {mail.items.length > 0 ? (
        <>
          <div className="filters" role="tablist" aria-label="Mail filter">
            {(['all', 'urgent', 'academic', 'classroom', 'other'] as const).map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={filter === key}
                className={`filter ${filter === key ? 'filter--active' : ''}`}
                onClick={() => setFilter(key)}
              >
                {key === 'all'
                  ? 'All'
                  : key === 'urgent'
                    ? 'Urgent'
                    : key === 'academic'
                      ? 'Academic'
                      : key === 'classroom'
                        ? 'Classroom'
                        : 'Other'}
              </button>
            ))}
          </div>

          <div className="mail-list">
            {visible.map((item) => (
              <article
                key={item.id}
                className={`mail-item card ${isHighStakes(item) ? 'mail-item--urgent' : ''}`}
              >
                <div className="mail-top">
                  <span className="mail-from">{senderLabel(item)}</span>
                  <span className="mail-time">{timeAgo(item.received_at)}</span>
                </div>
                <h2 className="mail-subject">{item.subject || '(no subject)'}</h2>
                {item.snippet ? <p className="mail-snippet">{item.snippet}</p> : null}
                <div className="mail-foot">
                  <span className={`chip ${isHighStakes(item) ? 'chip--urgent' : ''}`}>
                    {CATEGORY_LABELS[item.category] ?? item.category}
                  </span>
                  <a
                    className="mail-open"
                    href={`https://mail.google.com/mail/u/0/#inbox/${item.id}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open in Gmail <Icon name="link" size={14} />
                  </a>
                </div>
              </article>
            ))}
          </div>

          {visible.length === 0 ? <p className="hint">Nothing in this filter.</p> : null}
        </>
      ) : null}
    </section>
  );
}

function AssignmentCard({ item }: { item: AssignmentItem }): ReactNode {
  const done = isDone(item.state);
  const unknown = item.state === null;
  const due = dueMeta(item.due_at, done || unknown);
  const submission = submissionMeta(item);

  return (
    <article
      className={`assignment card ${due.tone === 'danger' && !done && !unknown ? 'assignment--overdue' : ''}`}
    >
      <div className="assignment-top">
        <h3 className="assignment-title">{item.title}</h3>
        <span className={`due due--${due.tone}`}>{due.text}</span>
      </div>
      <div className="assignment-foot">
        <span className={`chip chip--${submission.tone}`}>{submission.text}</span>
        {item.link ? (
          <a className="mail-open" href={item.link} target="_blank" rel="noreferrer">
            Open in Classroom <Icon name="link" size={14} />
          </a>
        ) : null}
      </div>
    </article>
  );
}

function Classroom({
  assignments,
  onSync,
  syncing,
}: {
  assignments: AssignmentData;
  onSync: () => void;
  syncing: boolean;
}): ReactNode {
  const dated = assignments.items
    .filter((item) => item.due_at !== null)
    .sort((a, b) => (a.due_at ?? 0) - (b.due_at ?? 0));
  const undated = assignments.items
    .filter((item) => item.due_at === null)
    .sort((a, b) => a.title.localeCompare(b.title));

  const groups = new Map<string, AssignmentItem[]>();
  for (const item of dated) {
    const name = item.course_name ?? 'Classroom';
    const group = groups.get(name);
    if (group) group.push(item);
    else groups.set(name, [item]);
  }
  const orderedGroups = [...groups.entries()].sort((a, b) => {
    const nextDue = (items: AssignmentItem[]): number => {
      const pending = items.find((item) => !isDone(item.state));
      return pending?.due_at ?? items[0].due_at ?? Number.POSITIVE_INFINITY;
    };
    return nextDue(a[1]) - nextDue(b[1]) || a[0].localeCompare(b[0]);
  });
  const usingEmail = assignments.items.some((item) => item.source === 'gmail');

  return (
    <section className="screen">
      <ScreenHead title="Classroom" />

      {assignments.reconnect ? (
        <div className="banner banner--warn">
          <div>
            <p className="banner-title">Classroom needs reconnecting.</p>
            <p className="banner-copy">
              Google's Classroom permission is missing or expired. One tap re-consents.
            </p>
          </div>
          <a className="btn btn--ghost" href="/auth/login?reconnect=1">
            Reconnect
          </a>
        </div>
      ) : null}

      <div className="sync-bar card">
        <div className="sync-copy">
          <span className={`pill ${assignments.sync?.status === 'ok' ? '' : 'pill--muted'}`}>
            <span className="dot" />{' '}
            {assignments.sync?.status === 'ok'
              ? 'Synced'
              : assignments.sync
                ? assignments.sync.status
                : 'Waiting'}
          </span>
          <span className="sync-text">
            {assignments.sync?.last_run_at
              ? `Checked ${timeAgo(assignments.sync.last_run_at)}`
              : 'Not checked yet'}
            {assignments.items.length > 0 ? ` · ${assignments.items.length} items` : ''}
          </span>
        </div>
        <button type="button" className="btn btn--ghost" onClick={onSync} disabled={syncing}>
          {syncing ? 'Checking…' : 'Check now'}
        </button>
      </div>

      {usingEmail ? (
        <p className="hint">
          Classroom: using email source. Submission state is not tracked for those items.
        </p>
      ) : null}

      {assignments.error ? <p className="hint hint--warn">{assignments.error}</p> : null}
      {assignments.sync?.error && !assignments.error ? (
        <p className="hint hint--warn">{assignments.sync.error}</p>
      ) : null}

      {assignments.loading && assignments.items.length === 0 ? (
        <div className="card">
          <p className="card-copy">Loading assignments…</p>
        </div>
      ) : null}

      {!assignments.loading && !assignments.error && assignments.items.length === 0 ? (
        <Empty
          title="No assignments yet"
          body="The Worker checks active Classroom courses every thirty minutes. If this stays empty, run a manual check or reconnect Google."
          action={
            <button type="button" className="btn btn--ghost" onClick={onSync} disabled={syncing}>
              {syncing ? 'Checking…' : 'Check Classroom'}
            </button>
          }
        />
      ) : null}

      {orderedGroups.map(([course, items]) => (
        <section className="course" key={course}>
          <div className="course-head">
            <h2 className="course-name">{course}</h2>
            <span className="course-count">{items.length}</span>
          </div>
          <div className="assignment-list">
            {items.map((item) => (
              <AssignmentCard key={item.id} item={item} />
            ))}
          </div>
        </section>
      ))}

      {undated.length > 0 ? (
        <details className="undated card">
          <summary className="undated-summary">
            <span>No due date</span>
            <span className="undated-count">{undated.length}</span>
          </summary>
          <ul className="undated-list">
            {undated.map((item) => (
              <li className="undated-item" key={item.id}>
                <span className="undated-course">{item.course_name ?? 'Classroom'}</span>
                <span className="undated-title">{item.title}</span>
                {item.link ? (
                  <a className="mail-open" href={item.link} target="_blank" rel="noreferrer">
                    Open
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

function AttendanceCard({
  subject,
  threshold,
}: {
  subject: AttendanceSubject;
  threshold: number;
}): ReactNode {
  const pct = subject.pct ?? 0;
  // `below` is true when the aggregate or any component is low. Only the
  // aggregate decides eligibility, so a weak component gets its own amber
  // state instead of the same red as a failing subject.
  const aggregateBelow = subject.mustAttend > 0;
  const componentLow = !aggregateBelow && subject.weak.length > 0;
  const state = aggregateBelow ? 'below' : componentLow ? 'weak' : '';
  const weakText = subject.weak
    .map(
      (component) =>
        `${component.component} at ${formatPct(component.pct)} (${component.mustAttend} ${component.component} in a row)`
    )
    .join(', ');
  const advice =
    subject.held === 0
      ? 'No classes held yet.'
      : subject.mustAttend > 0
        ? `Aggregate is below ${formatPct(threshold)}: attend ${subject.mustAttend} in a row.${
            weakText ? ` Also low — ${weakText}.` : ''
          }`
        : subject.weak.length > 0
          ? `Aggregate is fine, but ${weakText}.`
          : subject.canMiss > 0
            ? `You can miss ${subject.canMiss} ${subject.canMiss === 1 ? 'class' : 'classes'} and stay at ${formatPct(threshold)}.`
            : 'No room to miss a class right now.';

  return (
    <article className={`card att ${state ? `att--${state}` : ''}`}>
      <div className="att-head">
        <div className="att-id">
          <h2 className="att-name">{subject.name}</h2>
          <span className="att-code">
            {subject.code}
            {subject.aggregateLabel ? ` · ${subject.aggregateLabel}` : ''}
          </span>
        </div>
        <span className={`att-pct ${state ? `att-pct--${state}` : ''}`}>
          {formatPct(subject.pct)}
        </span>
      </div>

      <div className="att-bar" aria-hidden="true">
        <span
          className={`att-fill ${state ? `att-fill--${state}` : ''}`}
          style={{ width: `${Math.min(100, Math.max(0, pct * 100))}%` }}
        />
      </div>

      <p className="att-advice">{advice}</p>

      {subject.components.length > 1 ? (
        <ul className="att-parts">
          {subject.components.map((component) => (
            <li
              key={component.component}
              className={
                subject.weak.some((weak) => weak.component === component.component)
                  ? 'att-part--weak'
                  : ''
              }
            >
              <span className="att-part-label">{component.component}</span>
              <span className="att-part-pct">{formatPct(component.pct)}</span>
              <span className="att-part-count">
                {component.attended}/{component.held}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="att-counts">
          {subject.attended} of {subject.held} attended
        </p>
      )}
    </article>
  );
}

function Attendance({
  attendance,
  onRefresh,
  refreshing,
  onSelectSemester,
}: {
  attendance: AttendanceData;
  onRefresh: () => void;
  refreshing: boolean;
  onSelectSemester: (code: string) => void;
}): ReactNode {
  const staleDays =
    attendance.capturedAt === null
      ? null
      : Math.floor((Date.now() - attendance.capturedAt) / 86400000);
  const stale = staleDays !== null && staleDays >= 7;
  // Eligibility is the aggregate; a low component is a warning, not a failing
  // subject. Keep them apart so the headline stops claiming 0-below subjects
  // are "below the threshold".
  const below = attendance.subjects.filter((subject) => subject.mustAttend > 0);
  const componentLow = attendance.subjects.filter(
    (subject) => subject.mustAttend === 0 && subject.weak.length > 0
  );

  return (
    <section className="screen">
      <ScreenHead title="Attendance" />

      {attendance.semesters.length > 0 ? (
        <div className="card semester-bar">
          <label htmlFor="semester">Semester</label>
          <select
            id="semester"
            className="semester-select"
            value={attendance.semester ?? ''}
            onChange={(event) => onSelectSemester(event.target.value)}
          >
            {attendance.semesters.map((semester) => (
              <option key={semester.code} value={semester.code}>
                {semesterLabel(semester.code)}
                {semester.capturedAt ? ` · ${asOf(semester.capturedAt)}` : ''}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      {attendance.capturedAt !== null ? (
        <div className="sync-bar card">
          <div className="sync-copy">
            <span className={`pill ${stale ? 'pill--warn' : 'pill--muted'}`}>
              <span className="dot" /> {stale ? 'Stale snapshot' : 'Portal snapshot'}
            </span>
            <span className="sync-text">
              As of {asOf(attendance.capturedAt)} · threshold {formatPct(attendance.threshold)}
            </span>
          </div>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={onRefresh}
            disabled={refreshing}
          >
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      ) : null}

      {stale && staleDays !== null ? (
        <div className="banner banner--warn">
          <div>
            <p className="banner-title">This snapshot is {staleDays} days old.</p>
            <p className="banner-copy">
              The portal session only lives a few hours, so sync again from a logged-in portal tab.
              Steps are in Settings.
            </p>
          </div>
        </div>
      ) : null}

      {attendance.error ? <p className="hint hint--warn">{attendance.error}</p> : null}

      {attendance.capturedAt === null && !attendance.error ? (
        <Empty
          title="No snapshot yet"
          body="The portal cannot be polled safely. Install the bookmark from Settings on a desktop browser, log in to the portal, and click it — the portal calls run in your tab and only the numbers are sent."
          action={
            <a
              className="btn btn--ghost"
              href="https://webportal.jiit.ac.in:6011/studentportal/"
              target="_blank"
              rel="noreferrer"
            >
              Open the portal <Icon name="link" size={16} />
            </a>
          }
        />
      ) : null}

      {below.length > 0 ? (
        <p className="hint hint--warn">
          {below.length} {below.length === 1 ? 'subject is' : 'subjects are'} below{' '}
          {formatPct(attendance.threshold)}.
          {componentLow.length > 0
            ? ` ${componentLow.length} more ${
                componentLow.length === 1 ? 'has' : 'have'
              } a component below it.`
            : ''}
        </p>
      ) : componentLow.length > 0 ? (
        <p className="hint hint--caution">
          No subject is below {formatPct(attendance.threshold)}, but {componentLow.length}{' '}
          {componentLow.length === 1 ? 'has' : 'have'} a component below it.
        </p>
      ) : attendance.capturedAt !== null ? (
        <p className="hint hint--ok">Every subject is at or above {formatPct(attendance.threshold)}.</p>
      ) : null}

      {attendance.subjects.length > 0 ? (
        <div className="stack">
          {attendance.subjects.map((subject) => (
            <AttendanceCard
              key={subject.code}
              subject={subject}
              threshold={attendance.threshold}
            />
          ))}
        </div>
      ) : null}

      <p className="hint">
        Counts come from the portal's own per-class records, including extra and makeup classes.
        LazyLife never guesses or averages.
      </p>
    </section>
  );
}

function Exams(): ReactNode {
  return (
    <section className="screen">
      <ScreenHead title="Exams" />
      <Empty
        title="No schedule loaded yet"
        body="LazyLife will watch JIIT's public date sheets and examcell mail for new or changed exam dates."
        action={
          <a
            className="btn btn--ghost"
            href="https://www.jiit.ac.in/latest-announcements?type=end-term-exam-of-odd-sem-2026"
            target="_blank"
            rel="noreferrer"
          >
            JIIT announcements <Icon name="link" size={16} />
          </a>
        }
      />
    </section>
  );
}

function Settings({
  health,
  healthError,
  retry,
  email,
  mail,
  assignments,
  attendance,
  onAttendanceSaved,
}: {
  health: Health | null;
  healthError: string | null;
  retry: () => void;
  email: string | null;
  mail: MailData;
  assignments: AssignmentData;
  attendance: AttendanceData;
  onAttendanceSaved: () => void;
}): ReactNode {
  const [sending, setSending] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [snippet, setSnippet] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [target, setTarget] = useState(() => Math.round(attendance.threshold * 100));
  const [savingTarget, setSavingTarget] = useState(false);
  const [targetMessage, setTargetMessage] = useState<string | null>(null);

  const classroomStatus = assignments.reconnect
    ? 'Reconnect needed'
    : assignments.sync?.status === 'ok'
      ? 'Synced'
      : assignments.sync?.status === 'partial'
        ? 'Partial'
        : assignments.sync?.status === 'error'
          ? 'Error'
          : email
            ? 'Authorized'
            : 'Not connected';
  const classroomTone =
    assignments.reconnect || assignments.sync?.status === 'error'
      ? 'warn'
      : assignments.sync?.status === 'ok'
        ? 'ok'
        : 'muted';

  const portalStatus =
    attendance.sync?.status === 'ok'
      ? 'Synced'
      : attendance.sync?.status === 'expired'
        ? 'Session expired'
        : attendance.sync?.status
          ? 'Error'
          : attendance.capturedAt
            ? 'Snapshot stored'
            : 'Not synced';
  const portalTone =
    attendance.sync?.status === 'ok' ? 'ok' : attendance.sync ? 'warn' : 'muted';

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const response = await fetch('/api/portal/bookmarklet', {
          headers: { accept: 'application/json' },
        });
        if (response.status === 401) {
          window.location.assign('/login');
          return;
        }
        const body = (await response.json()) as { ok?: boolean; snippet?: string };
        if (alive && body.ok && body.snippet) setSnippet(body.snippet);
      } catch {
        // The status rows already show whether the API is reachable.
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    setTarget(Math.round(attendance.threshold * 100));
  }, [attendance.threshold]);

  async function copySnippet(): Promise<void> {
    if (!snippet) return;
    try {
      await navigator.clipboard.writeText(snippet);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
  }

  async function saveTarget(): Promise<void> {
    setSavingTarget(true);
    setTargetMessage(null);
    try {
      const response = await fetch('/api/settings/attendance-threshold', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ percent: target }),
      });
      if (response.status === 401) {
        window.location.assign('/login');
        return;
      }
      const body = (await response.json()) as { ok?: boolean; error?: string };
      if (body.ok) {
        setTargetMessage(`Target saved at ${target}%.`);
        onAttendanceSaved();
      } else {
        setTargetMessage(body.error ?? 'Could not save the target.');
      }
    } catch {
      setTargetMessage('Could not reach the API.');
    } finally {
      setSavingTarget(false);
    }
  }

  const savedTarget = Math.round(attendance.threshold * 100);
  const targetDirty = target !== savedTarget;

  async function sendTest(): Promise<void> {
    setSending(true);
    setTest(null);
    try {
      const response = await fetch('/api/ntfy-test', { method: 'POST' });
      if (response.status === 401) {
        window.location.assign('/login');
        return;
      }
      const body = (await response.json()) as { ok?: boolean; error?: string };
      setTest(
        body.ok
          ? { ok: true, text: 'Sent. Check your phone.' }
          : { ok: false, text: body.error ?? `Failed (${response.status}).` }
      );
    } catch {
      setTest({ ok: false, text: 'Could not reach the API.' });
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="screen">
      <ScreenHead title="Settings" />

      <div className="card">
        <h2 className="card-title">Connections</h2>
        <Row
          label="Signed in as"
          value={email ?? '—'}
          tone={email ? 'ok' : 'muted'}
        />
        <Row
          label="App API"
          value={healthError ? 'Unreachable' : health ? (health.ok ? 'Live' : 'Degraded') : 'Checking'}
          tone={healthError || health?.ok === false ? 'warn' : 'ok'}
        />
        <Row
          label="Database"
          value={health?.checks.db === 'ok' ? 'Connected' : 'Not reachable'}
          tone={health?.checks.db === 'ok' ? 'ok' : 'warn'}
        />
        <Row
          label="Gmail"
          value={mail.reconnect ? 'Reconnect needed' : email ? 'Authorized' : 'Not connected'}
          tone={mail.reconnect ? 'warn' : email ? 'ok' : 'muted'}
        />
        <Row
          label="Last mail sync"
          value={mail.sync?.last_run_at ? timeAgo(mail.sync.last_run_at) : '—'}
        />
        <Row label="Classroom" value={classroomStatus} tone={classroomTone} />
        <Row
          label="Last Classroom sync"
          value={assignments.sync?.last_run_at ? timeAgo(assignments.sync.last_run_at) : '—'}
        />
        {assignments.items.some((item) => item.source === 'gmail') ? (
          <Row label="Classroom source" value="Email fallback" tone="warn" />
        ) : null}
        <Row label="Portal" value={portalStatus} tone={portalTone} />
        <Row
          label="Last portal sync"
          value={
            attendance.sync?.last_success_at
              ? timeAgo(attendance.sync.last_success_at)
              : attendance.capturedAt
                ? asOf(attendance.capturedAt)
                : '—'
          }
        />
        <Row
          label="Attendance threshold"
          value={formatPct(attendance.threshold)}
          tone="muted"
        />
        <Row
          label="Alerts"
          value={health?.config.ntfy ? 'Configured' : 'Not configured'}
          tone={health?.config.ntfy ? 'ok' : 'warn'}
        />
        {healthError ? (
          <button type="button" className="btn btn--ghost btn--wide" onClick={retry}>
            Retry health check
          </button>
        ) : null}
        {mail.reconnect || assignments.reconnect ? (
          <a className="btn btn--wide settings-reconnect" href="/auth/login?reconnect=1">
            Reconnect Google
          </a>
        ) : null}
        <a className="btn btn--ghost btn--wide settings-signout" href="/auth/logout">
          Sign out
        </a>
      </div>

      <div className="card">
        <h2 className="card-title">Alerts</h2>
        <p className="card-copy">
          ntfy delivers priority-4 and priority-5 alerts even when the app is closed. Send one
          to prove the pipe.
        </p>
        <button
          type="button"
          className="btn btn--wide"
          onClick={() => void sendTest()}
          disabled={sending || !health?.config.ntfy}
        >
          {sending ? 'Sending…' : 'Send test notification'}
        </button>
        {!health?.config.ntfy ? (
          <p className="hint">Set NTFY_TOPIC before testing.</p>
        ) : null}
        {test ? (
          <p className={`hint ${test.ok ? 'hint--ok' : 'hint--warn'}`}>{test.text}</p>
        ) : null}
      </div>

      <div className="card">
        <h2 className="card-title">Attendance target</h2>
        <p className="card-copy">
          Every "can miss" count, "must attend" number, and threshold alert uses this target.
          JIIT's debarment line is 75%; set higher if you want a buffer.
        </p>
        <div className="target-row">
          <input
            className="target-slider"
            type="range"
            min={50}
            max={100}
            step={1}
            value={target}
            aria-label="Attendance target percentage"
            onChange={(event) => setTarget(Number(event.target.value))}
          />
          <output className="target-value">{target}%</output>
        </div>
        {targetDirty ? (
          <button
            type="button"
            className="btn btn--wide"
            onClick={() => void saveTarget()}
            disabled={savingTarget}
          >
            {savingTarget ? 'Saving…' : `Save ${target}% target`}
          </button>
        ) : (
          <p className="hint">Using {savedTarget}% right now.</p>
        )}
        {targetMessage ? <p className="hint hint--warn">{targetMessage}</p> : null}
      </div>

      <div className="card">
        <h2 className="card-title">Portal attendance</h2>
        <p className="card-copy">
          The portal keeps a Google session alive for only two to four hours and refuses to
          refresh it, so this sync is manual. The bookmark runs the portal calls inside your own
          tab, so the session never leaves your browser — no password, no stored token.
        </p>
        <ol className="steps">
          <li>Install the bookmark once, from a desktop browser.</li>
          <li>Log in to the portal in that browser.</li>
          <li>Click the bookmark while the portal tab is open.</li>
        </ol>
        <a className="btn btn--wide" href="/portal/bookmarklet" target="_blank" rel="noreferrer">
          Install the bookmark
        </a>
        <p className="hint portal-steps-hint">
          Android Chrome can't run a bookmarklet, so the sync itself needs a laptop. Viewing
          attendance on the phone is unaffected.
        </p>
        <details className="snippet-details">
          <summary>Use the console instead</summary>
          <pre className="snippet">{snippet ?? 'Loading snippet…'}</pre>
          <button
            type="button"
            className="btn btn--ghost btn--wide"
            onClick={() => void copySnippet()}
            disabled={!snippet}
          >
            {copyState === 'copied' ? 'Copied' : 'Copy snippet'}
          </button>
        </details>
        {copyState === 'failed' ? (
          <p className="hint hint--warn">Copy failed — select the text manually.</p>
        ) : null}
        <a
          className="btn btn--wide portal-open"
          href="https://webportal.jiit.ac.in:6011/studentportal/"
          target="_blank"
          rel="noreferrer"
        >
          Open the portal <Icon name="link" size={16} />
        </a>
      </div>

      <div className="card">
        <h2 className="card-title">About</h2>
        <Row label="Version" value={health?.version ? `v${health.version}` : '—'} />
        <Row label="Timezone" value="Asia/Kolkata" />
        <Row label="Install" value="Chrome → Add to Home screen" />
        <p className="card-copy small">
          LazyLife is one person's app. No accounts, no sharing, no analytics.
        </p>
      </div>
    </section>
  );
}

export default function App(): ReactNode {
  const [screen, setScreen] = useState<Screen>(() => screenFromHash(window.location.hash));
  const [health, setHealth] = useState<Health | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [mail, setMail] = useState<MailData>({
    loading: true,
    error: null,
    items: [],
    sync: null,
    reconnect: false,
  });
  const [assignments, setAssignments] = useState<AssignmentData>({
    loading: true,
    error: null,
    items: [],
    sync: null,
    reconnect: false,
  });
  const [attendance, setAttendance] = useState<AttendanceData>({
    loading: true,
    error: null,
    capturedAt: null,
    threshold: 0.75,
    semester: null,
    semesters: [],
    subjects: [],
    sync: null,
  });
  const [refreshingAttendance, setRefreshingAttendance] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncingClassroom, setSyncingClassroom] = useState(false);

  async function loadHealth(): Promise<void> {
    setHealthError(null);
    try {
      const response = await fetch('/api/health', { headers: { accept: 'application/json' } });
      const body = (await response.json()) as Health;
      setHealth(body);
      if (!response.ok) setHealthError('API responded with an error');
    } catch {
      setHealthError('API unreachable');
    }
  }

  async function loadSession(): Promise<void> {
    try {
      const response = await fetch('/api/session', { headers: { accept: 'application/json' } });
      if (response.status === 401) {
        window.location.assign('/login');
        return;
      }
      const body = (await response.json()) as Session;
      if (body.ok) setEmail(body.email);
    } catch {
      // The health card already surfaces an unreachable API.
    }
  }

  async function loadMail(): Promise<void> {
    setMail((previous) => ({ ...previous, loading: true, error: null }));
    try {
      const response = await fetch('/api/mail?limit=100', {
        headers: { accept: 'application/json' },
      });
      if (response.status === 401) {
        window.location.assign('/login');
        return;
      }
      const body = (await response.json()) as {
        ok?: boolean;
        items?: MailItem[];
        sync?: MailSync | null;
        reconnect?: boolean;
        error?: string;
      };
      setMail({
        loading: false,
        error: response.ok ? null : body.error ?? `Mail request failed (${response.status}).`,
        items: body.items ?? [],
        sync: body.sync ?? null,
        reconnect: Boolean(body.reconnect),
      });
    } catch {
      setMail((previous) => ({ ...previous, loading: false, error: 'Could not reach the API.' }));
    }
  }

  async function loadAssignments(): Promise<void> {
    setAssignments((previous) => ({ ...previous, loading: true, error: null }));
    try {
      const response = await fetch('/api/assignments', {
        headers: { accept: 'application/json' },
      });
      if (response.status === 401) {
        window.location.assign('/login');
        return;
      }
      const body = (await response.json()) as {
        ok?: boolean;
        items?: AssignmentItem[];
        sync?: MailSync | null;
        reconnect?: boolean;
        error?: string;
      };
      setAssignments({
        loading: false,
        error: response.ok
          ? null
          : body.error ?? `Classroom request failed (${response.status}).`,
        items: body.items ?? [],
        sync: body.sync ?? null,
        reconnect: Boolean(body.reconnect),
      });
    } catch {
      setAssignments((previous) => ({
        ...previous,
        loading: false,
        error: 'Could not reach the API.',
      }));
    }
  }

  async function loadAttendance(selected?: string | null): Promise<void> {
    setAttendance((previous) => ({ ...previous, loading: true, error: null }));
    try {
      const query = selected ? `?semester=${encodeURIComponent(selected)}` : '';
      const response = await fetch(`/api/attendance${query}`, {
        headers: { accept: 'application/json' },
      });
      if (response.status === 401) {
        window.location.assign('/login');
        return;
      }
      const body = (await response.json()) as {
        ok?: boolean;
        capturedAt?: number | null;
        threshold?: number;
        semester?: string | null;
        semesters?: AttendanceSemester[];
        subjects?: AttendanceSubject[];
        sync?: MailSync | null;
        error?: string;
      };
      setAttendance({
        loading: false,
        error: response.ok ? null : body.error ?? `Attendance request failed (${response.status}).`,
        capturedAt: body.capturedAt ?? null,
        threshold: body.threshold ?? 0.75,
        semester: body.semester ?? null,
        semesters: body.semesters ?? [],
        subjects: body.subjects ?? [],
        sync: body.sync ?? null,
      });
    } catch {
      setAttendance((previous) => ({
        ...previous,
        loading: false,
        error: 'Could not reach the API.',
      }));
    }
  }

  async function refreshAttendance(): Promise<void> {
    setRefreshingAttendance(true);
    try {
      await loadAttendance(attendance.semester);
    } finally {
      setRefreshingAttendance(false);
    }
  }

  async function syncNow(): Promise<void> {
    setSyncing(true);
    try {
      const response = await fetch('/api/sync/gmail', { method: 'POST' });
      if (response.status === 401) {
        window.location.assign('/login');
        return;
      }
      await Promise.all([loadMail(), loadAssignments()]);
    } catch {
      await Promise.all([loadMail(), loadAssignments()]);
    } finally {
      setSyncing(false);
    }
  }

  async function syncClassroomNow(): Promise<void> {
    setSyncingClassroom(true);
    try {
      const response = await fetch('/api/sync/classroom', { method: 'POST' });
      if (response.status === 401) {
        window.location.assign('/login');
        return;
      }
      await loadAssignments();
    } catch {
      await loadAssignments();
    } finally {
      setSyncingClassroom(false);
    }
  }

  useEffect(() => {
    void loadHealth();
    void loadSession();
    void loadMail();
    void loadAssignments();
    void loadAttendance();
  }, []);

  useEffect(() => {
    function onHashChange(): void {
      setScreen(screenFromHash(window.location.hash));
    }
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [screen]);

  function go(next: Screen): void {
    setScreen(next);
    window.location.hash = next === 'today' ? '' : next;
  }

  function renderScreen(): ReactNode {
    switch (screen) {
      case 'mail':
        return <Mail mail={mail} onSync={() => void syncNow()} syncing={syncing} />;
      case 'classroom':
        return (
          <Classroom
            assignments={assignments}
            onSync={() => void syncClassroomNow()}
            syncing={syncingClassroom}
          />
        );
      case 'attendance':
        return (
          <Attendance
            attendance={attendance}
            onRefresh={() => void refreshAttendance()}
            refreshing={refreshingAttendance}
            onSelectSemester={(code) => void loadAttendance(code)}
          />
        );
      case 'exams':
        return <Exams />;
      case 'settings':
        return (
          <Settings
            health={health}
            healthError={healthError}
            retry={() => void loadHealth()}
            email={email}
            mail={mail}
            assignments={assignments}
            attendance={attendance}
            onAttendanceSaved={() => void refreshAttendance()}
          />
        );
      case 'today':
      default:
        return (
          <Today
            health={health}
            healthError={healthError}
            retry={() => void loadHealth()}
            go={go}
            mail={mail}
            assignments={assignments}
            attendance={attendance}
          />
        );
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <button type="button" className="brand" onClick={() => go('today')}>
          <span className="brand-mark">LL</span>
          <span className="brand-name">LazyLife</span>
        </button>
        <button
          type="button"
          className={`icon-btn ${screen === 'settings' ? 'icon-btn--active' : ''}`}
          onClick={() => go('settings')}
          aria-label="Settings"
        >
          <Icon name="settings" />
        </button>
      </header>

      <main className="main">{renderScreen()}</main>

      <nav className="tabbar" aria-label="Main">
        {NAV.map((item) => (
          <button
            key={item.id}
            type="button"
            className="tab"
            aria-current={screen === item.id ? 'page' : undefined}
            onClick={() => go(item.id)}
          >
            <Icon name={item.icon} size={22} />
            <span>{item.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
