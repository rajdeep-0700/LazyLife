/**
 * Path B: parse Google Classroom notification emails.
 *
 * The email is a fallback for when the Classroom API is unavailable. It gives
 * course, title, due date, and a link; it never gives submission state. The
 * parser is pure so the network and D1 code stay thin and testable.
 */

export type ParsedClassroomMail = {
  externalId: string;
  courseId: string;
  courseName: string | null;
  title: string;
  dueAt: number | null;
  link: string;
};

export type ClassroomMailInput = {
  from: string;
  subject: string;
  text: string;
  /** Message internalDate in epoch ms. Used only to infer a missing year. */
  emailDateMs: number;
};

const IST_OFFSET_MINUTES = 330;
const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

const ASSIGNMENT_SUBJECT =
  /^\s*(?:new\s+assignment|updated\s+assignment|due\s+(?:today|tomorrow))\b/i;
const ASSIGNMENT_MARKER =
  /^(?:new\s+assignment|updated\s+assignment|due\s+(?:today|tomorrow))$/i;
const COURSE_WORK_PATH = /\/c\/([A-Za-z0-9_-]+)\/a\/([A-Za-z0-9_-]+)/;
const DUE_LINE = /^due\s+[a-z]{3,9}\.?\s+\d{1,2}\b/i;

function clean(value: string, max: number): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

function isClassroomAddress(from: string): boolean {
  const address = from.match(/<([^>]+)>/)?.[1]?.trim().toLowerCase() ?? from.trim().toLowerCase();
  return (
    /@classroom\.google\.com$/i.test(address) ||
    /@classroom-noreply\.google\.com$/i.test(address) ||
    /^classroom-noreply@google\.com$/i.test(address)
  );
}

/** True when the subject is a notification that can describe an assignment. */
export function isClassroomAssignmentMail(from: string, subject: string): boolean {
  return isClassroomAddress(from) && ASSIGNMENT_SUBJECT.test(subject);
}

function isNoise(line: string): boolean {
  return (
    line.length === 0 ||
    /^<?https?:\/\//i.test(line) ||
    /^<?mailto:/i.test(line) ||
    /^notification settings$/i.test(line) ||
    /^this email was sent to you/i.test(line) ||
    /^google llc\b/i.test(line)
  );
}

function meaningful(lines: string[], from: number, step: 1 | -1): string | null {
  for (let index = from; index >= 0 && index < lines.length; index += step) {
    const line = lines[index];
    if (isNoise(line)) continue;
    if (
      /^(?:see details|view assignment|open assignment|posted on)\b/i.test(line) ||
      /^due\s+/i.test(line)
    ) {
      return null;
    }
    return line;
  }
  return null;
}

function decodeClassroomId(encoded: string): string | null {
  const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  try {
    const bytes = Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
    const decoded = new TextDecoder().decode(bytes);
    return /^\d+$/.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

function inferYear(month: number, day: number, emailDateMs: number): number {
  const ist = new Date(emailDateMs + IST_OFFSET_MINUTES * 60 * 1000);
  const year = ist.getUTCFullYear();
  const candidate = Date.UTC(year, month, day);
  const emailDay = Date.UTC(year, ist.getUTCMonth(), ist.getUTCDate());
  // A December notification for a January deadline needs the next year.
  return candidate < emailDay - 30 * DAY_MS ? year + 1 : year;
}

/**
 * Parse a "Due Nov 23" / "Due Nov 23, 11:59 PM" line as an IST instant.
 * Date-only notifications mean 23:59 IST, matching the Classroom UI.
 */
export function parseClassroomDueLine(line: string, emailDateMs: number): number | null {
  const match = /^due\s+([a-z]{3,9})\.?\s+(\d{1,2})\b/i.exec(line);
  if (!match) return null;

  const month = MONTHS[match[1].toLowerCase()];
  const day = Number(match[2]);
  if (month === undefined || !Number.isFinite(day) || day < 1 || day > 31) return null;

  const rest = line.slice(match[0].length);
  const explicitYear = /\b(20\d{2})\b/.exec(rest);
  const time = /(\d{1,2}):(\d{2})\s*(am|pm)?/i.exec(line);

  let hours = 23;
  let minutes = 59;
  if (time) {
    let hour = Number(time[1]);
    const minute = Number(time[2]);
    const meridiem = time[3]?.toLowerCase();
    if (hour >= 1 && hour <= 12 && minute <= 59) {
      if (meridiem === 'pm' && hour !== 12) hour += 12;
      if (meridiem === 'am' && hour === 12) hour = 0;
      hours = hour;
      minutes = minute;
    }
  }

  const year = explicitYear ? Number(explicitYear[1]) : inferYear(month, day, emailDateMs);
  return Date.UTC(year, month, day) + (hours * 60 + minutes - IST_OFFSET_MINUTES) * 60 * 1000;
}

export function parseClassroomMail(input: ClassroomMailInput): ParsedClassroomMail | null {
  if (!isClassroomAssignmentMail(input.from, input.subject)) return null;

  const lines = input.text.replace(/\r/g, '').split('\n').map((line) => line.trim());
  const marker = lines.findIndex((line) => ASSIGNMENT_MARKER.test(line));
  if (marker < 0) return null;

  const path = COURSE_WORK_PATH.exec(input.text);
  if (!path) return null;

  const courseId = decodeClassroomId(path[1]);
  const workId = decodeClassroomId(path[2]);
  if (!courseId || !workId) return null;

  const courseName = meaningful(lines, marker - 1, -1);
  const bodyTitle = meaningful(lines, marker + 1, 1);
  const subjectTitle = /"([^"]+)"/.exec(input.subject)?.[1] ?? null;
  const title = clean(bodyTitle ?? subjectTitle ?? '', 300);
  if (!title) return null;

  const dueLine = lines.find((line) => DUE_LINE.test(line));
  const dueAt = dueLine ? parseClassroomDueLine(dueLine, input.emailDateMs) : null;

  return {
    externalId: `classroom:${workId}`,
    courseId,
    courseName: courseName ? clean(courseName, 200) : null,
    title,
    dueAt,
    link: `https://classroom.google.com/c/${path[1]}/a/${path[2]}`,
  };
}

/** Decode a Gmail body part (base64url) into UTF-8 text. */
export function decodeGmailBody(data: string): string {
  const base64 = data.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const bytes = Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
