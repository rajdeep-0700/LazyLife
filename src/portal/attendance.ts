/**
 * Pure portal attendance parsing and "how many can I still miss" math.
 *
 * Shapes come from the Slice 1 capture: `getstudentattendancedetail` lists
 * subjects with L/T/P component ids, and `getstudentsubjectpersentage` returns
 * one record per held class with `present: "Present" | "Absent"`. Counting the
 * records gives exact held/attended. Extra classes are skipped because the
 * portal's own percentage skips them; Makup classes are counted.
 *
 * The L+T aggregate is the theory percentage. A subject with no theory (only
 * practical) uses P as its aggregate.
 */

export type AttendanceRecord = {
  present?: string | null;
  classtype?: string | null;
};

export type ComponentKey = 'L' | 'T' | 'P';

export type Counts = { attended: number; held: number };

export type ComponentCount = Counts & { component: ComponentKey };

export type SubjectInput = {
  subjectid?: string | null;
  subjectcode?: string | null;
  individualsubjectcode?: string | null;
};

export type ComponentRecords = Partial<Record<ComponentKey, AttendanceRecord[]>>;

export type ParsedSubject = {
  /** Stable short code, e.g. the portal's individualsubjectcode. */
  subjectKey: string;
  /** Human-readable label for the card. */
  subjectName: string;
  components: ComponentCount[];
  /** "L+T", "L", "T", "P", or "" when nothing was captured. */
  aggregateLabel: string;
  aggregate: Counts | null;
};

const COMPONENT_ORDER: ComponentKey[] = ['L', 'T', 'P'];
const EPSILON = 1e-9;

export function countRecords(records: AttendanceRecord[]): Counts {
  let attended = 0;
  let held = 0;
  for (const record of records) {
    // Extra classes are not part of the portal's percentage. Verified against
    // the captured summary: CI111 L is 32/41 = 78.0 and L+T is 45/56 = 80.4,
    // and both only match once the Extra rows are dropped. Makup classes are
    // real replacements and stay in. A row with no classtype still counts.
    if (
      typeof record?.classtype === 'string' &&
      record.classtype.trim().toLowerCase() === 'extra'
    ) {
      continue;
    }
    held += 1;
    if (
      typeof record?.present === 'string' &&
      record.present.trim().toLowerCase() === 'present'
    ) {
      attended += 1;
    }
  }
  return { attended, held };
}

export function aggregateComponents(
  components: ComponentCount[]
): { label: string; counts: Counts } | null {
  const byComponent = new Map(components.map((component) => [component.component, component]));
  const lecture = byComponent.get('L');
  const tutorial = byComponent.get('T');
  const practical = byComponent.get('P');

  if (lecture || tutorial) {
    const label = lecture && tutorial ? 'L+T' : lecture ? 'L' : 'T';
    return {
      label,
      counts: {
        attended: (lecture?.attended ?? 0) + (tutorial?.attended ?? 0),
        held: (lecture?.held ?? 0) + (tutorial?.held ?? 0),
      },
    };
  }

  if (practical) {
    return { label: 'P', counts: { attended: practical.attended, held: practical.held } };
  }

  return null;
}

export function parseSubject(subject: SubjectInput, records: ComponentRecords): ParsedSubject {
  const components: ComponentCount[] = [];
  for (const key of COMPONENT_ORDER) {
    const list = records[key];
    if (!Array.isArray(list)) continue;
    components.push({ component: key, ...countRecords(list) });
  }

  const subjectKey =
    subject.individualsubjectcode?.trim() ||
    subject.subjectid?.trim() ||
    subject.subjectcode?.trim() ||
    'unknown';
  const subjectName = subject.subjectcode?.trim() || subjectKey;
  const aggregate = aggregateComponents(components);

  return {
    subjectKey,
    subjectName,
    components,
    aggregateLabel: aggregate?.label ?? '',
    aggregate: aggregate?.counts ?? null,
  };
}

/** Fraction in 0..1, or null when no classes have been held. */
export function attendancePct(counts: Counts): number | null {
  return counts.held > 0 ? counts.attended / counts.held : null;
}

/** Strictly below the threshold; exactly at it is not below. */
export function isBelowThreshold(counts: Counts, threshold: number): boolean {
  const pct = attendancePct(counts);
  if (pct === null) return false;
  return pct + EPSILON < threshold;
}

/** Whole classes that can be missed while staying at or above the threshold. */
export function canMiss(counts: Counts, threshold: number): number {
  if (counts.held === 0 || !(threshold > 0 && threshold < 1)) return 0;
  return Math.max(0, Math.floor(counts.attended / threshold - counts.held + EPSILON));
}

/** Whole consecutive classes needed to climb back to the threshold. */
export function mustAttend(counts: Counts, threshold: number): number {
  if (counts.held === 0 || !(threshold > 0 && threshold < 1)) return 0;
  if (!isBelowThreshold(counts, threshold)) return 0;
  return Math.max(
    0,
    Math.ceil((threshold * counts.held - counts.attended) / (1 - threshold) - EPSILON)
  );
}
