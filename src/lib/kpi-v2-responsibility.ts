import type { PrismaClient } from '@prisma/client';
import { MIN_SHIFT_OVERLAP_MS, shiftOf, shiftOverlapMs, type DutySnapshot } from '@/lib/kpi-v2-duty';
import type { KpiOccurrence } from '@/lib/kpi-v2-engine';

export const RESPONSIBILITY_SHIFTS = ['all', 'morning', 'evening'] as const;

export type Responsibility = {
  branchId: string;
  station: string;
  shift: string;
  primaryEmployeeId: string;
  substituteEmployeeId: string | null;
};

export type TransferReason =
  | 'ON_LEAVE'
  | 'HOLIDAY'
  | 'NOT_SCHEDULED'
  | 'OUTSIDE_SHIFT'
  | 'PHOTO_OFF'
  | 'REASSIGNED';

export type Assignment = {
  employeeId: string;
  shiftId: string | null;
  /** Set when the substitute took over from the person first responsible. */
  transfer: { from: string; reason: TransferReason } | null;
};

export const responsibilityKey = (branchId: string, station: string | null) => `${branchId}:${station}`;

/**
 * One owner per task: the person responsible for its station whose published shift covers it, else the
 * substitute. Where two shifts overlap the window, the one covering more of it. Nobody on duty: no owner,
 * and the task stays with the branch. Tasks of a station without anyone responsible are not touched here.
 */
export function assignByResponsibility(
  occurrences: KpiOccurrence[],
  duty: DutySnapshot,
  responsibilities: Responsibility[],
  /** People the app can send each task to: active, and photos switched on. */
  eligible: Map<string, Set<string>>
): Map<string, Assignment> {
  const out = new Map<string, Assignment>();
  if (duty.state !== 'linked') return out;
  const days = new Map<string, DutySnapshot['employeeDays']>();
  for (const d of duty.employeeDays) days.set(d.employeeId, [...(days.get(d.employeeId) ?? []), d]);
  const rows = new Map<string, Responsibility[]>();
  for (const r of responsibilities) {
    const key = responsibilityKey(r.branchId, r.station);
    rows.set(key, [...(rows.get(key) ?? []), r]);
  }
  for (const o of occurrences) {
    const found = (rows.get(responsibilityKey(o.branchId, o.jobGroup)) ?? []).flatMap((r): (Assignment & { overlap: number })[] => {
      const cover = (id: string) =>
        (days.get(id) ?? [])
          .filter((d) => d.branchId === o.branchId && (r.shift === 'all' || shiftOf(d) === r.shift))
          .map((d) => ({ d, overlap: shiftOverlapMs(d, o.windowStartAt, o.dueAt) }))
          .filter((x) => x.overlap >= MIN_SHIFT_OVERLAP_MS)
          .sort((a, b) => b.overlap - a.overlap)[0];
      const can = (id: string) => eligible.get(o.taskOccurrenceId)?.has(id) ?? false;
      const primary = cover(r.primaryEmployeeId);
      if (primary && can(r.primaryEmployeeId)) {
        return [{ employeeId: r.primaryEmployeeId, shiftId: primary.d.shiftId ?? null, transfer: null, overlap: primary.overlap }];
      }
      const substitute =
        r.substituteEmployeeId && can(r.substituteEmployeeId) ? cover(r.substituteEmployeeId) : undefined;
      if (!r.substituteEmployeeId || !substitute) return [];
      const status = days.get(r.primaryEmployeeId)?.find((d) => d.day === o.day)?.status;
      const reason: TransferReason = primary
        ? 'PHOTO_OFF'
        : status === 'leave'
          ? 'ON_LEAVE'
          : status === 'holiday'
            ? 'HOLIDAY'
            : status === 'working'
              ? 'OUTSIDE_SHIFT'
              : 'NOT_SCHEDULED';
      return [{
        employeeId: r.substituteEmployeeId,
        shiftId: substitute.d.shiftId ?? null,
        transfer: { from: r.primaryEmployeeId, reason },
        overlap: substitute.overlap,
      }];
    });
    const best = found.sort((a, b) => b.overlap - a.overlap)[0];
    if (best) out.set(o.taskOccurrenceId, { employeeId: best.employeeId, shiftId: best.shiftId, transfer: best.transfer });
  }
  return out;
}

export const photoOccurrenceId = (t: { branchId: string; scheduleId: string; periodKey: string }) =>
  `photo:${t.branchId}:${t.scheduleId}:${t.periodKey}`;

/**
 * Leaves out the tasks that belong to somebody else, so one task reaches one person. A task without an
 * owner is still shown to everyone who can do it.
 */
export async function withoutOthersTasks<
  T extends { branchId: string; scheduleId: string; periodKey: string; assigneeEmployeeId: string },
>(prisma: PrismaClient, tasks: T[]): Promise<T[]> {
  const days = [...new Set(tasks.map((t) => t.periodKey))];
  if (!days.length) return tasks;
  const owners = new Map(
    (
      await prisma.kpiV2TaskOwner.findMany({
        where: { day: { in: days } },
        select: { taskOccurrenceId: true, employeeId: true },
      })
    ).map((o) => [o.taskOccurrenceId, o.employeeId])
  );
  return tasks.filter((t) => (owners.get(photoOccurrenceId(t)) ?? t.assigneeEmployeeId) === t.assigneeEmployeeId);
}

/** Stations with somebody responsible, and who can be sent their tasks. */
export async function loadResponsiblePeople(prisma: PrismaClient): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  for (const r of await prisma.kpiV2Responsibility.findMany()) {
    const key = responsibilityKey(r.branchId, r.station);
    const people = out.get(key) ?? new Set<string>();
    people.add(r.primaryEmployeeId);
    if (r.substituteEmployeeId) people.add(r.substituteEmployeeId);
    out.set(key, people);
  }
  return out;
}
