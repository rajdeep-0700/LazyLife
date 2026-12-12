/**
 * Minimal JIIT portal client for manual attendance sync.
 *
 * The caller supplies a short-lived bearer token captured from a logged-in
 * portal tab. This module never stores, logs, or returns the token; it is only
 * used in request headers for the duration of one sync.
 *
 * Shapes are pinned by the Slice 1 capture (spikes/portal/fixtures/schema.json):
 *   info      -> response.headerlist[0].stynumber, response.semlist[0]
 *   detail    -> response.studentattendancelist[]
 *   percentage-> response.studentAttdsummarylist[] (one row per held class)
 */

import type { AttendanceRecord, ComponentKey, ComponentRecords } from './attendance.ts';

export const PORTAL_API = 'https://webportal.jiit.ac.in:6011/StudentPortalAPI';

export type PortalInput = {
  token: string;
  instituteid: string;
};

export type PortalSubject = {
  subjectid: string;
  /** Human-readable subject name when the portal provides one. */
  subjectcode: string;
  /** Short stable code, e.g. 26PHY101. */
  individualsubjectcode: string;
  components: ComponentRecords;
};

export type PortalAttendance = {
  registrationCode: string;
  registrationid: string;
  subjects: PortalSubject[];
};

export type PortalErrorCode = 'expired' | 'failed' | 'unreachable';

export class PortalError extends Error {
  code: PortalErrorCode;

  constructor(code: PortalErrorCode, message: string) {
    super(message);
    this.name = 'PortalError';
    this.code = code;
  }
}

export type PortalResponse = { status: number; json: unknown };

/** One POST to the portal API. Injectable so tests never touch the network. */
export type PortalPost = (
  route: string,
  body: Record<string, unknown>
) => Promise<PortalResponse>;

type ComponentSpec = { key: ComponentKey; idField: string };

const COMPONENTS: ComponentSpec[] = [
  { key: 'L', idField: 'Lsubjectcomponentid' },
  { key: 'T', idField: 'Tsubjectcomponentid' },
  { key: 'P', idField: 'Psubjectcomponentid' },
];

const COMPONENT_CONCURRENCY = 4;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function responseStatus(json: unknown): { ok: boolean; status: string; errors: string[] } {
  if (!isRecord(json) || !isRecord(json.status)) {
    return { ok: false, status: '', errors: [] };
  }
  const ok = json.status.responseStatus === 'Success';
  const raw = json.status.errors;
  const list = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
  return {
    ok,
    status: text(json.status.responseStatus),
    errors: list.map(toMessage).filter(Boolean),
  };
}

/** The portal sometimes sends objects instead of strings in `errors`. */
function toMessage(entry: unknown): string {
  if (typeof entry === 'string') return entry.trim();
  if (isRecord(entry)) {
    for (const key of ['message', 'errorMessage', 'description', 'error']) {
      const value = entry[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    try {
      return JSON.stringify(entry).slice(0, 120);
    } catch {
      return '';
    }
  }
  return '';
}

// Deliberately narrow: a bare "invalid" would misread "Invalid institute" as an
// expired session and tell the user to log in again for no reason.
const EXPIRED_HINT = /token|expired|session|log\s*-?\s*in|logon|unauthori[sz]ed|forbidden/i;

function toPortalError(response: PortalResponse, label: string): PortalError {
  if (response.status === 401 || response.status === 403) {
    return new PortalError('expired', `The portal session expired (${label})`);
  }
  const { status, errors } = responseStatus(response.json);
  if (EXPIRED_HINT.test([status, ...errors].join(' '))) {
    return new PortalError('expired', `The portal session expired (${label})`);
  }
  const detail = errors.length
    ? ` — ${errors.join('; ').slice(0, 180)}`
    : status
      ? ` — portal status "${status}"`
      : '';
  return new PortalError('failed', `The portal rejected the ${label} step${detail}`);
}

function requireOk(response: PortalResponse, label: string): Record<string, unknown> {
  const { ok } = responseStatus(response.json);
  if (response.status === 401 || response.status === 403 || !ok) {
    throw toPortalError(response, label);
  }
  if (!isRecord(response.json) || !isRecord(response.json.response)) {
    throw new PortalError('failed', `The portal ${label} response was unreadable`);
  }
  return response.json.response;
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  run: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;

  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await run(items[index]);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker())
  );
  return results;
}

function readRecords(json: unknown): AttendanceRecord[] {
  if (!isRecord(json) || !isRecord(json.response)) return [];
  const list = json.response.studentAttdsummarylist;
  if (!Array.isArray(list)) return [];
  return list.map((row) => ({
    present: isRecord(row) ? (typeof row.present === 'string' ? row.present : null) : null,
    classtype: isRecord(row) && typeof row.classtype === 'string' ? row.classtype : null,
  }));
}

export function defaultPortalPost(input: PortalInput): PortalPost {
  return async (route, body) => {
    let response: Response;
    try {
      response = await fetch(PORTAL_API + route, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          origin: 'https://webportal.jiit.ac.in:6011',
          referer: 'https://webportal.jiit.ac.in:6011/studentportal/',
          authorization: `Bearer ${input.token}`,
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new PortalError('unreachable', 'Could not reach the portal');
    }

    const raw = await response.text();
    let json: unknown = null;
    try {
      json = JSON.parse(raw);
    } catch {
      json = null;
    }
    return { status: response.status, json };
  };
}

/** Fetch every subject's attendance records, component by component. */
export async function fetchAttendance(
  input: PortalInput,
  post: PortalPost = defaultPortalPost(input)
): Promise<PortalAttendance> {
  const info = requireOk(
    await post('/StudentClassAttendance/getstudentInforegistrationforattendence', {
      instituteid: input.instituteid,
    }),
    'info'
  );

  const header = Array.isArray(info.headerlist) ? info.headerlist[0] : null;
  const sem = Array.isArray(info.semlist) ? info.semlist[0] : null;
  if (!isRecord(header) || !isRecord(sem)) {
    throw new PortalError('failed', 'The portal did not return a semester');
  }

  const stynumber = header.stynumber;
  const registrationid = text(sem.registrationid);
  const registrationcode = text(sem.registrationcode);
  if (stynumber === undefined || !registrationid || !registrationcode) {
    throw new PortalError('failed', 'The portal did not return a semester');
  }

  const detail = requireOk(
    await post('/StudentClassAttendance/getstudentattendancedetail', {
      instituteid: input.instituteid,
      stynumber,
      registrationid,
      registrationcode,
    }),
    'detail'
  );

  const list = Array.isArray(detail.studentattendancelist)
    ? detail.studentattendancelist
    : [];
  const subjects = list.filter(isRecord);

  const parsed = await mapLimit(subjects, COMPONENT_CONCURRENCY, async (subject) => {
    const subjectid = text(subject.subjectid);
    const subjectcode = text(subject.subjectcode);
    const individualsubjectcode = text(subject.individualsubjectcode);

    const wanted = COMPONENTS.flatMap((spec) => {
      const componentid = text(subject[spec.idField]);
      return componentid ? [{ key: spec.key, componentid }] : [];
    });

    const components = await mapLimit(wanted, 2, async ({ key, componentid }) => {
      const response = await post('/StudentClassAttendance/getstudentsubjectpersentage', {
        instituteid: input.instituteid,
        subjectid,
        registrationid,
        cmpidkey: [{ subjectcomponentid: componentid }],
        subjectcode: individualsubjectcode,
        registrationcode,
      });
      requireOk(response, `percentage ${key}`);
      return { key, records: readRecords(response.json) };
    });

    const byComponent: ComponentRecords = {};
    for (const { key, records } of components) byComponent[key] = records;

    return {
      subjectid,
      subjectcode,
      individualsubjectcode,
      components: byComponent,
    } satisfies PortalSubject;
  });

  return { registrationCode: registrationcode, registrationid, subjects: parsed };
}
