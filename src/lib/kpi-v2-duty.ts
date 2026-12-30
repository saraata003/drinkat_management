/**
 * Duty data owned by the HRM (shifts, leave, branch days, leader responsibility). The engine reads
 * this shape and nothing else. The HTTP side is in kpi-v2-hrm-client.ts.
 */
export type DutyDayStatus = 'working' | 'leave' | 'holiday' | 'not_scheduled';

export type DutyDay = {
  employeeId: string;
  /** Asia/Amman date the shift starts on. A night shift belongs to the evening it starts. */
  day: string;
  status: DutyDayStatus;
  branchId?: string;
  /** barista | kitchen. Missing: works both, or the HRM has not said. */
  jobGroup?: string;
  shiftStartAt?: Date;
  shiftEndAt?: Date;
};

export type BranchDay = { branchId: string; day: string; open: boolean };

/** Inclusive dates. */
export type ResponsibilityPeriod = {
  employeeId: string;
  branchId: string;
  from: string;
  to: string;
  /** The HRM does not know the start: this leader was in place before it began keeping the log. */
  startUnknown?: boolean;
};

/** What the HRM says about a person. null: it has not said, which is never read as part time. */
export type DutyPerson = { employeeId: string; employmentType: 'full_time' | 'part_time' | null; active: boolean | null };

export type DutySnapshot = {
  /** not_linked: no HRM yet. unavailable: linked, but it did not answer. */
  state: 'linked' | 'not_linked' | 'unavailable';
  people: DutyPerson[];
  employeeDays: DutyDay[];
  branchDays: BranchDay[];
  responsibilityPeriods: ResponsibilityPeriod[];
};

export function emptyDuty(state: DutySnapshot['state']): DutySnapshot {
  return { state, people: [], employeeDays: [], branchDays: [], responsibilityPeriods: [] };
}

/** Shorter overlaps than this do not make somebody responsible for a task window. */
export const MIN_SHIFT_OVERLAP_MS = 60 * 60_000;

export function shiftOverlapMs(d: DutyDay, windowStartAt: Date, dueAt: Date): number {
  if (d.status !== 'working' || !d.shiftStartAt || !d.shiftEndAt) return 0;
  const start = Math.max(d.shiftStartAt.getTime(), windowStartAt.getTime());
  const end = Math.min(d.shiftEndAt.getTime(), dueAt.getTime());
  return Math.max(0, end - start);
}
