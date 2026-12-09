export type ClassroomDate = {
  year: number;
  month: number;
  day: number;
};

export type ClassroomTime = {
  hours?: number | null;
  minutes?: number | null;
};

/**
 * Turn Classroom's UTC due date/time into an epoch.
 *
 * Classroom returns dueDate and dueTime in UTC. When a teacher does not set a
 * time, the API's sentinel is 23:59 UTC, which is 05:29 the next morning in
 * IST. For this single-user IST app, a date-only deadline means 23:59 IST
 * (18:29 UTC), which is what the Classroom UI communicates to the student.
 */
export function classroomDueAt(
  dueDate?: ClassroomDate | null,
  dueTime?: ClassroomTime | null
): number | null {
  if (!dueDate) return null;

  const { year, month, day } = dueDate;
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return null;
  }

  const hasTime = typeof dueTime?.hours === 'number' && Number.isFinite(dueTime.hours);
  const hours = hasTime ? dueTime.hours! : 18;
  const minutes = hasTime ? (dueTime.minutes ?? 0) : 29;
  return Date.UTC(year, month - 1, day, hours, minutes);
}
