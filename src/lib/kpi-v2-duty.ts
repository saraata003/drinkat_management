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

export const STATIONS = ['barista', 'kitchen'] as const;
/** The three daily photo windows, Asia/Amman. The night one ends the next morning. */
export const SHIFTS = { morning: [8, 14], midday: [14, 20], night: [20, 32] } as const;
export type ShiftKey = keyof typeof SHIFTS;
export type DutyAssignment = { employeeId: string; station: string | null; shift: string | null };

/**
 * Duty as it counts for handing out named tasks: the station chosen here replaces the HRM's, and a chosen
 * shift keeps only the published hours inside it. It narrows a published shift and never adds one, so
 * leave and days off still hold. Scoring reads the untouched duty.
 */
export function applyAssignments(duty: DutySnapshot, assignments: DutyAssignment[]): DutySnapshot {
  const byId = new Map(assignments.map((a) => [a.employeeId, a]));
  return {
    ...duty,
    employeeDays: duty.employeeDays.flatMap((d) => {
      const a = byId.get(d.employeeId);
      if (!a || d.status !== 'working') return [d];
      const next = a.station ? { ...d, jobGroup: a.station } : d;
      const hours = SHIFTS[a.shift as ShiftKey];
      if (!hours || !d.shiftStartAt || !d.shiftEndAt) return [next];
      const midnight = new Date(`${d.day}T00:00:00+03:00`).getTime();
      // The day before too: a shift that starts after midnight falls in the night that began the evening before.
      return [-24, 0].flatMap((shiftBy) => {
        const from = Math.max(d.shiftStartAt!.getTime(), midnight + (hours[0] + shiftBy) * 3_600_000);
        const to = Math.min(d.shiftEndAt!.getTime(), midnight + (hours[1] + shiftBy) * 3_600_000);
        return to > from ? [{ ...next, shiftStartAt: new Date(from), shiftEndAt: new Date(to) }] : [];
      });
    }),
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
