export const DUE_SOON_MS = 48 * 60 * 60 * 1000;

const HIGH_STAKES = /\b(exam|test|quiz|viva|important)\b/i;

export type ClassroomAlertCandidate = {
  dedupe: string;
  title: string;
  dueSoon: boolean;
};

function clean(value: string, max: number): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

export function isSubmitted(state: string | null): boolean {
  return state === 'TURNED_IN' || state === 'RETURNED';
}

export function highStakesKeyword(title: string): string | null {
  const match = HIGH_STAKES.exec(title);
  return match ? match[1].toLowerCase() : null;
}

/**
 * Decide whether a coursework item deserves a priority-4 alert.
 *
 * Submitted work never alerts. Work due within 48 hours beats the "new
 * high-stakes item" rule so one item cannot produce two notifications.
 * The first successful sync only backfills: it does not call every stored
 * item new.
 */
export function classroomAlertFor(
  work: {
    externalId: string;
    title: string;
    state: string | null;
    dueAt: number | null;
  },
  options: { now: number; firstRun: boolean; known: boolean }
): ClassroomAlertCandidate | null {
  if (isSubmitted(work.state)) return null;

  if (
    work.dueAt !== null &&
    work.dueAt > options.now &&
    work.dueAt <= options.now + DUE_SOON_MS
  ) {
    const tracked = work.state === null ? ' (submission not tracked)' : '';
    return {
      dedupe: `assignment:${work.externalId}:due48`,
      title: clean(`Due in 48h - ${work.title}${tracked}`, 140),
      dueSoon: true,
    };
  }

  if (!options.firstRun && !options.known) {
    const keyword = highStakesKeyword(work.title);
    if (keyword && (work.dueAt === null || work.dueAt > options.now)) {
      return {
        dedupe: `assignment:${work.externalId}:new`,
        title: clean(`New ${keyword} - ${work.title}`, 140),
        dueSoon: false,
      };
    }
  }

  return null;
}
