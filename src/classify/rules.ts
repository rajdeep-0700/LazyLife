export type MailCategory =
  | 'urgent'
  | 'academic'
  | 'admin'
  | 'classroom'
  | 'newsletter'
  | 'other';

export type MailInput = {
  from: string;
  subject: string;
  snippet: string;
  hasListUnsubscribe: boolean;
};

export type Classification = {
  category: MailCategory;
  isUrgent: boolean;
  /** Priority used by the notifier; null means store only, never alert. */
  priority: 3 | 4 | 5 | null;
  /** Short label safe to send to ntfy (no mail content). */
  label: string;
  reason: string | null;
};

type SenderRule = {
  pattern: RegExp;
  label: string;
};

/**
 * Sender rules from the design (§11.4). They only apply to JIIT addresses:
 * `no-reply@accounts.google.com` must not match the "accounts" office rule.
 */
const SENDER_RULES: SenderRule[] = [
  { pattern: /\bregistrar\b/i, label: 'Registrar mail' },
  { pattern: /\bdean\b/i, label: 'Dean mail' },
  { pattern: /\bexam(?:cell)?\b/i, label: 'Exam cell mail' },
  { pattern: /\bacademic\b/i, label: 'Academic office mail' },
  { pattern: /\baccounts?\b/i, label: 'Accounts mail' },
  { pattern: /\bhod\b/i, label: 'HOD mail' },
];

/** Keyword rules. Word boundaries, case-insensitive (§11.4). */
const KEYWORD_RULES: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bdetained\b/i, label: 'Detained' },
  { pattern: /\bdebarred\b/i, label: 'Debarred' },
  { pattern: /\bmandatory\b/i, label: 'Mandatory' },
  { pattern: /\blast date\b/i, label: 'Last date' },
  { pattern: /\bdeadline\b/i, label: 'Deadline' },
  { pattern: /\bfees?\b/i, label: 'Fee' },
  { pattern: /\bfine\b/i, label: 'Fine' },
  { pattern: /\bexams?\b/i, label: 'Exam' },
  { pattern: /\bviva\b/i, label: 'Viva' },
  { pattern: /\battendance\s+shortage\b/i, label: 'Attendance shortage' },
  { pattern: /\bpenalty\b/i, label: 'Penalty' },
  { pattern: /\bwithheld\b/i, label: 'Withheld' },
  { pattern: /\bresults?\b/i, label: 'Result' },
];

const JIIT_DOMAIN = /(?:^|@|\.)(?:mail\.)?jiit\.ac\.in$/i;

const CLASSROOM_SENDERS = [
  /@classroom\.google\.com$/i,
  /@classroom-noreply\.google\.com$/i,
];

/** Extract the bare address from `Name <addr>` or a bare address. */
export function parseAddress(from: string): string {
  const angle = from.match(/<([^>]+)>/);
  if (angle) return angle[1].trim().toLowerCase();
  return from.trim().toLowerCase();
}

/** Extract a display name when present. */
export function parseName(from: string): string | null {
  const angle = from.match(/^\s*"?([^"<]*?)"?\s*<[^>]+>\s*$/);
  if (!angle) return null;
  const name = angle[1].trim();
  return name || null;
}

export function classifyMail(input: MailInput): Classification {
  const address = parseAddress(input.from);
  const text = `${input.subject}\n${input.snippet}`;
  const isJiit = JIIT_DOMAIN.test(address);
  const isClassroom = CLASSROOM_SENDERS.some((pattern) => pattern.test(address));

  if (isClassroom) {
    const keyword = KEYWORD_RULES.find((rule) => rule.pattern.test(text));
    return {
      category: 'classroom',
      isUrgent: false,
      priority: 4,
      label: 'Classroom update',
      reason: keyword ? `classroom keyword: ${keyword.label}` : 'classroom notification',
    };
  }

  if (isJiit) {
    const sender = SENDER_RULES.find((rule) => rule.pattern.test(address));
    if (sender) {
      return {
        category: 'urgent',
        isUrgent: true,
        priority: 5,
        label: sender.label,
        reason: `sender rule: ${sender.label}`,
      };
    }

    const keyword = KEYWORD_RULES.find((rule) => rule.pattern.test(text));
    if (keyword) {
      return {
        category: 'urgent',
        isUrgent: true,
        priority: 5,
        label: 'Important mail',
        reason: `keyword: ${keyword.label}`,
      };
    }

    return {
      category: 'academic',
      isUrgent: false,
      priority: null,
      label: 'Academic mail',
      reason: null,
    };
  }

  if (input.hasListUnsubscribe) {
    return {
      category: 'newsletter',
      isUrgent: false,
      priority: null,
      label: 'Newsletter',
      reason: null,
    };
  }

  return {
    category: 'other',
    isUrgent: false,
    priority: null,
    label: 'Mail',
    reason: null,
  };
}
