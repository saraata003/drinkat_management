/**
 * Duty data owned by the HRM (attendance, shifts, leave, branch days, leader responsibility).
 * The HRM API is not available yet, so `loadDutySnapshot` reports `not_linked`. When its field list
 * arrives, only that function changes: the engine reads this shape and nothing else.
 */
export type DutyDayStatus = 'working' | 'leave' | 'holiday' | 'not_scheduled';

export type DutyDay = {
  employeeId: string;
  /** Asia/Amman date the shift starts on. A night shift belongs to the evening it starts. */
  day: string;
  status: DutyDayStatus;
  branchId?: string;
  jobGroup?: string;
  shiftStartAt?: Date;
  shiftEndAt?: Date;
};

export type BranchDay = { branchId: string; day: string; open: boolean };

/** Inclusive dates. */
export type ResponsibilityPeriod = { employeeId: string; branchId: string; from: string; to: string };

export type DutySnapshot = {
  /** not_linked: no HRM yet. unavailable: linked, but it did not answer. */
  state: 'linked' | 'not_linked' | 'unavailable';
  employeeDays: DutyDay[];
  branchDays: BranchDay[];
  responsibilityPeriods: ResponsibilityPeriod[];
};

export function emptyDuty(state: DutySnapshot['state']): DutySnapshot {
  return { state, employeeDays: [], branchDays: [], responsibilityPeriods: [] };
}

export async function loadDutySnapshot(): Promise<DutySnapshot> {
  return emptyDuty('not_linked');
}

/** Shorter overlaps than this do not make somebody responsible for a task window. */
export const MIN_SHIFT_OVERLAP_MS = 60 * 60_000;

export function shiftOverlapMs(d: DutyDay, windowStartAt: Date, dueAt: Date): number {
  if (d.status !== 'working' || !d.shiftStartAt || !d.shiftEndAt) return 0;
  const start = Math.max(d.shiftStartAt.getTime(), windowStartAt.getTime());
  const end = Math.min(d.shiftEndAt.getTime(), dueAt.getTime());
  return Math.max(0, end - start);
}
