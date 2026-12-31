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
  /** The HRM's reference for that station in that branch. */
  stationRef?: string;
  shiftStartAt?: Date;
  shiftEndAt?: Date;
  /** The HRM's own id of this published shift. */
  shiftId?: string;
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
export type DutyPerson = { employeeId: string; employmentType: 'full_time' | 'part_time' | null; active: boolean | null; jobTitle?: string | null };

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

/** Station ids. Fixed for good: names may change, these never do. */
export const STATIONS = ['barista', 'kitchen'] as const;
export type StationKey = (typeof STATIONS)[number];
export type ShiftName = 'morning' | 'evening';

/** A published shift by when it starts, Asia/Amman: 5:00-13:59 is morning, the rest evening. */
export function shiftOf(d: DutyDay): ShiftName {
  const hour = d.shiftStartAt ? new Date(d.shiftStartAt.getTime() + 3 * 3_600_000).getUTCHours() : 8;
  return hour >= 5 && hour < 14 ? 'morning' : 'evening';
}

/** The station known here replaces the HRM's. Leave, days off and hours are never changed. */
export function withStations(duty: DutySnapshot, stations: Map<string, string>): DutySnapshot {
  if (!stations.size) return duty;
  return {
    ...duty,
    employeeDays: duty.employeeDays.map((d) => ({ ...d, jobGroup: stations.get(d.employeeId) ?? d.jobGroup })),
  };
}

/** Shorter overlaps than this do not make somebody responsible for a task window. */
export const MIN_SHIFT_OVERLAP_MS = 60 * 60_000;

export function shiftOverlapMs(d: DutyDay, windowStartAt: Date, dueAt: Date): number {
  if (d.status !== 'working' || !d.shiftStartAt || !d.shiftEndAt) return 0;
  const start = Math.max(d.shiftStartAt.getTime(), windowStartAt.getTime());
  const end = Math.min(d.shiftEndAt.getTime(), dueAt.getTime());
  return Math.max(0, end - start);
}
