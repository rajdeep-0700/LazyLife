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

function ScreenHead({ title, lede }: { title: string; lede: string }): ReactNode {
  return (
    <header className="screen-head">
      <h1>{title}</h1>
      <p className="lede">{lede}</p>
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
}: {
  health: Health | null;
  healthError: string | null;
  retry: () => void;
  go: (screen: Screen) => void;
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

  return (
    <section className="screen">
      <p className="eyebrow">{dateLabel}</p>
      <h1 className="hero-title">{greeting}</h1>
      <p className="lede">Mail, deadlines, attendance, and exams. One screen, no hunting.</p>

      <StatusCard health={health} error={healthError} onRetry={retry} />

      <div className="stack">
        <SectionCard
          icon="mail"
          title="Mail"
          detail="Not connected yet."
          meta="Next"
          onClick={() => go('mail')}
        />
        <SectionCard
          icon="book"
          title="Classroom"
          detail="Assignments will land here."
          meta="Next"
          onClick={() => go('classroom')}
        />
        <SectionCard
          icon="chart"
          title="Attendance"
          detail="Exact can-miss counts after a portal sync."
          meta="Later"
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
          <span className="pill">Phase 1</span>
          <span className="setup-step">1 of 6</span>
        </div>
        <p className="setup-title">The shell is alive.</p>
        <p className="setup-copy">
          Worker, database, installable app, and alerts are next. Gmail is the first data
          source to connect.
        </p>
        <div className="progress" aria-hidden="true">
          <span className="progress-fill progress-fill--p1" />
        </div>
      </div>
    </section>
  );
}

function Mail(): ReactNode {
  return (
    <section className="screen">
      <ScreenHead title="Mail" lede="Sorted, but only when you need it." />
      <Empty
        title="No Gmail yet"
        body="Gmail is the backbone of LazyLife. Once connected, registrar mail and Classroom notices land here first."
        action={
          <a className="btn btn--ghost" href="https://mail.google.com/" target="_blank" rel="noreferrer">
            Open Gmail <Icon name="link" size={16} />
          </a>
        }
      />
    </section>
  );
}

function Classroom(): ReactNode {
  return (
    <section className="screen">
      <ScreenHead title="Classroom" lede="Due dates, before they bite." />
      <Empty
        title="No assignments yet"
        body="The Classroom API connects after Gmail. If JIIT blocks it, notification emails become the fallback source."
        action={
          <a
            className="btn btn--ghost"
            href="https://classroom.google.com/"
            target="_blank"
            rel="noreferrer"
          >
            Open Classroom <Icon name="link" size={16} />
          </a>
        }
      />
    </section>
  );
}

function Attendance(): ReactNode {
  return (
    <section className="screen">
      <ScreenHead title="Attendance" lede="Exact numbers, not guesses." />
      <div className="card prose">
        <h2>Why this is manual</h2>
        <p>
          The portal keeps a Google session alive for only two to four hours, and it refuses
          to refresh it. There is no honest way to poll it from a server.
        </p>
        <p>
          So LazyLife will sync on demand: log into the portal, tap one bookmark, and the
          Worker fetches every class and computes how many you can still miss.
        </p>
        <p className="muted">The sync flow arrives in Phase 4.</p>
      </div>
      <a
        className="btn btn--wide"
        href="https://webportal.jiit.ac.in:6011/studentportal/"
        target="_blank"
        rel="noreferrer"
      >
        Open the portal <Icon name="link" size={16} />
      </a>
    </section>
  );
}

function Exams(): ReactNode {
  return (
    <section className="screen">
      <ScreenHead title="Exams" lede="Date sheets change. You should know." />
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
}: {
  health: Health | null;
  healthError: string | null;
  retry: () => void;
  email: string | null;
}): ReactNode {
  const [sending, setSending] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);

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
      <ScreenHead title="Settings" lede="Connections, alerts, and the small print." />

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
        <Row label="Gmail" value={email ? 'Authorized' : 'Not connected'} tone={email ? 'ok' : 'muted'} />
        <Row label="Classroom" value={email ? 'Authorized' : 'Not connected'} tone={email ? 'ok' : 'muted'} />
        <Row label="Portal" value="Manual sync" />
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
        <a className="btn btn--ghost btn--wide settings-signout" href="/auth/logout">
          Sign out
        </a>
      </div>

      <div className="card">
        <h2 className="card-title">Alerts</h2>
        <p className="card-copy">
          ntfy delivers priority-5 alerts even when the app is closed. Send one to prove the
          pipe.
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

  useEffect(() => {
    void loadHealth();
    void loadSession();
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
        return <Mail />;
      case 'classroom':
        return <Classroom />;
      case 'attendance':
        return <Attendance />;
      case 'exams':
        return <Exams />;
      case 'settings':
        return (
          <Settings
            health={health}
            healthError={healthError}
            retry={() => void loadHealth()}
            email={email}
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
