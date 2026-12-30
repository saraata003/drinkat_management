import { createHash } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { parseTemplateFields } from '@/lib/formTemplate';
import { kpiPeriodInstantBounds, KPI_ROSTER_ROLES, monthPeriodKey, photoPeriodKeysForKpi } from '@/lib/kpi-compute';
import { answerQualityParts } from '@/lib/kpi-engine';
import { applyAssignments, type DutyPerson, type DutySnapshot } from '@/lib/kpi-v2-duty';
import { loadDutySnapshot } from '@/lib/kpi-v2-hrm-client';
import {
  classifyTaskScope,
  computeKpiV2,
  distributeEmployeeTasks,
  EMPLOYEE_PHOTO_CODES,
  isBeforeKpiV2Start,
  isLeaderRole,
  taskDifficulty,
  type KpiOccurrence,
  type KpiSwitch,
  type KpiV2Input,
  type KpiV2Issue,
  type KpiV2Result,
} from '@/lib/kpi-v2-engine';
import { pickPhotoWindowWinner } from '@/lib/photo-branch-claim';
import { RETIRED_PHOTO_CODES } from '@/lib/photo-official-windows';

/** Off unless switched on, so merging the code changes nothing on a live system by itself. */
export function isKpiV2Enabled(): boolean {
  let fromCf: string | undefined;
  try {
    const { env } = getCloudflareContext({ async: false }) as { env?: { KPI_V2_ENABLED?: string } };
    fromCf = env?.KPI_V2_ENABLED;
  } catch {
    fromCf = undefined;
  }
  return (fromCf ?? process.env['KPI_V2_ENABLED']) === '1';
}

/** v2 rates whole months only: shorter spans rarely hold enough reviewed evidence. */
export function parseKpiV2Period(raw: string | null | undefined): string | null {
  const m = /^\d{4}-(\d{2})$/.exec(raw?.trim() ?? '');
  return m && Number(m[1]) >= 1 && Number(m[1]) <= 12 ? m[0] : null;
}

/**
 * Who has a KPI. The switch set here wins. Otherwise the HRM decides: full-time active staff are on,
 * part-time are off, and leaders are on. This app's own employment type is never used or changed.
 */
export function resolveKpiSwitch(
  employees: { id: string; role: string }[],
  settings: { employeeId: string; enabled: boolean }[],
  people: DutyPerson[]
): Map<string, KpiSwitch> {
  const chosen = new Map(settings.map((s) => [s.employeeId, s.enabled]));
  const hrm = new Map(people.map((p) => [p.employeeId, p]));
  return new Map(
    employees.map((e): [string, KpiSwitch] => {
      const own = chosen.get(e.id);
      if (own !== undefined) return [e.id, own ? 'on' : 'off'];
      const person = hrm.get(e.id);
      if (person?.active === false) return [e.id, 'off'];
      if (isLeaderRole(e.role)) return [e.id, 'on'];
      if (person?.employmentType === 'full_time') return [e.id, 'on'];
      return [e.id, person?.employmentType === 'part_time' ? 'off' : 'unknown'];
    })
  );
}

const OPEN = ['scheduled', 'due', 'in_progress', 'overdue'];

/**
 * One occurrence per schedule, branch and day. The app stores one row per possible submitter; the
 * first submit closes it for the branch, so those rows are one task, not many.
 */
export async function loadPhotoOccurrences(
  prisma: PrismaClient,
  days: { from: string; to: string },
  branchId?: string
): Promise<KpiOccurrence[]> {
  const where = {
    periodKey: { gte: days.from, lte: days.to },
    branchId,
    type: { code: { notIn: [...RETIRED_PHOTO_CODES] } },
  };
  const [schedules, open, done] = await Promise.all([
    prisma.photoCheckSchedule.findMany({
      select: {
        id: true,
        role: true,
        employeeId: true,
        employee: { select: { role: true } },
        type: { select: { code: true, groupKey: true } },
      },
    }),
    prisma.photoCheckTask.groupBy({
      by: ['scheduleId', 'branchId', 'periodKey', 'windowStartAt', 'dueAt'],
      where: { ...where, status: { in: OPEN } },
    }),
    prisma.photoCheckTask.findMany({
      where: { ...where, status: 'completed' },
      select: {
        id: true,
        scheduleId: true,
        branchId: true,
        periodKey: true,
        windowStartAt: true,
        dueAt: true,
        submission: { select: { employeeId: true, submittedAt: true, status: true } },
      },
    }),
  ]);
  const scheduleById = new Map(schedules.map((s) => [s.id, s]));
  const winners = new Map<string, (typeof done)[number][]>();
  for (const row of done) {
    const key = `photo:${row.branchId}:${row.scheduleId}:${row.periodKey}`;
    winners.set(key, [...(winners.get(key) ?? []), row]);
  }

  const out: KpiOccurrence[] = [];
  const build = (
    id: string,
    row: { scheduleId: string; branchId: string; periodKey: string; windowStartAt: Date; dueAt: Date },
    submission: { employeeId: string; submittedAt: Date; status: string } | null
  ) => {
    const schedule = scheduleById.get(row.scheduleId);
    if (!schedule) return;
    const review = !submission
      ? null
      : submission.status === 'approved' || submission.status === 'rejected'
        ? submission.status
        : 'pending';
    out.push({
      taskOccurrenceId: id,
      scope: classifyTaskScope({ role: schedule.role, namedEmployeeRole: schedule.employee?.role ?? null }),
      typeCode: schedule.type.code,
      jobGroup: schedule.type.groupKey,
      branchId: row.branchId,
      day: row.periodKey,
      windowStartAt: row.windowStartAt,
      dueAt: row.dueAt,
      responsibleEmployeeId: schedule.employeeId,
      performedByEmployeeId: submission?.employeeId ?? null,
      submittedAt: submission?.submittedAt ?? null,
      review,
      // The QC decision only. The AI score is advice, and most approved photos have none.
      quality: review === 'approved' ? 100 : review === 'rejected' ? 0 : null,
    });
  };
  for (const [id, rows] of winners) {
    const winner = pickPhotoWindowWinner(
      rows.map((r) => ({ id: r.id, submittedAt: r.submission?.submittedAt ?? null, row: r }))
    )!.row;
    build(id, winner, winner.submission);
  }
  const added = new Set<string>();
  for (const row of open) {
    const id = `photo:${row.branchId}:${row.scheduleId}:${row.periodKey}`;
    if (winners.has(id) || added.has(id)) continue;
    added.add(id);
    build(id, row, null);
  }
  return out;
}

/** Guided inspections: one row per named person, or one shared task when nobody was named. */
export async function loadInspectionOccurrences(
  prisma: PrismaClient,
  days: { from: string; to: string },
  branchId?: string
): Promise<{ occurrences: KpiOccurrence[]; occurrenceByTaskId: Map<string, string> }> {
  const tasks = await prisma.inspectionTask.findMany({
    where: { periodKey: { gte: days.from, lte: days.to }, branchId, status: { notIn: ['cancelled', 'excused'] } },
    select: {
      id: true,
      scheduleId: true,
      assigneeEmployeeId: true,
      branchId: true,
      periodKey: true,
      dueAt: true,
      createdAt: true,
      status: true,
      submittedAt: true,
      submissionId: true,
      templateVersion: { select: { category: true, fieldsJson: true } },
      schedule: { select: { role: true, employee: { select: { role: true } } } },
    },
    orderBy: [{ submittedAt: 'asc' }, { id: 'asc' }],
  });
  const completed = tasks.filter((t) => t.status === 'completed' && t.submissionId);
  // Joined through the task period rather than an id list: D1 caps bound parameters per query.
  const submissions = completed.length
    ? await prisma.managementFormSubmission.findMany({
        where: {
          branchId,
          submittedAt: {
            gte: completed[0].submittedAt ?? undefined,
            lte: new Date((completed[completed.length - 1].submittedAt ?? new Date()).getTime() + 60_000),
          },
        },
        select: { id: true, status: true, reviewedAt: true, answersJson: true },
      })
    : [];
  const submissionById = new Map(submissions.map((s) => [s.id, s]));
  const byOccurrence = new Map<string, KpiOccurrence>();
  const occurrenceByTaskId = new Map<string, string>();
  for (const t of tasks) {
    const scope = classifyTaskScope({
      role: t.schedule.role,
      namedEmployeeRole: t.schedule.employee?.role ?? null,
    });
    const shared = `inspection:${t.branchId}:${t.scheduleId}:${t.periodKey}`;
    const id = scope === 'branch' ? shared : `${shared}:${t.assigneeEmployeeId}`;
    occurrenceByTaskId.set(t.id, id);
    const isDone = t.status === 'completed' && !!t.submittedAt;
    const previous = byOccurrence.get(id);
    if (previous && (previous.submittedAt || !isDone)) continue;
    const submission = isDone ? submissionById.get(t.submissionId ?? '') : undefined;
    const review = !isDone
      ? null
      : submission?.status === 'denied'
        ? 'rejected'
        : submission?.status === 'approved' || submission?.reviewedAt
          ? 'approved'
          : 'pending';
    let quality: number | null = review === 'rejected' ? 0 : null;
    if (review === 'approved' && submission) {
      let answers: Record<string, string> = {};
      try {
        answers = JSON.parse(submission.answersJson || '{}') as Record<string, string>;
      } catch {
        answers = {};
      }
      const parts = answerQualityParts(parseTemplateFields(t.templateVersion.fieldsJson), answers);
      quality = parts.weightSum ? (parts.scoreSum / parts.weightSum) * 100 : null;
    }
    byOccurrence.set(id, {
      taskOccurrenceId: id,
      scope,
      typeCode: `inspection_${t.templateVersion.category}`,
      jobGroup: null,
      branchId: t.branchId,
      day: t.periodKey,
      windowStartAt: t.createdAt < t.dueAt ? t.createdAt : t.dueAt,
      dueAt: t.dueAt,
      responsibleEmployeeId: scope === 'branch' ? null : t.assigneeEmployeeId,
      performedByEmployeeId: isDone ? t.assigneeEmployeeId : null,
      submittedAt: isDone ? t.submittedAt : null,
      review,
      quality,
    });
  }
  return { occurrences: [...byOccurrence.values()], occurrenceByTaskId };
}

export async function loadKpiV2Input(
  prisma: PrismaClient,
  period: string,
  opts: { asOf?: Date; duty?: DutySnapshot; branchId?: string } = {}
): Promise<KpiV2Input> {
  const dayKeys = photoPeriodKeysForKpi(period);
  const bounds = kpiPeriodInstantBounds(period)!;
  const days = { from: dayKeys[0], to: dayKeys[dayKeys.length - 1] };
  const [duty, ownerRows, branches, employees, rules, photos, inspections, issueRows, settings] = await Promise.all([
    opts.duty ?? loadDutySnapshot(prisma, days),
    prisma.kpiV2TaskOwner.findMany({
      where: { day: { gte: days.from, lte: days.to } },
      select: { taskOccurrenceId: true, employeeId: true },
    }),
    prisma.branch.findMany({ where: { id: opts.branchId }, select: { id: true }, orderBy: { id: 'asc' } }),
    prisma.employee.findMany({
      where: { status: { not: 'terminated' }, role: { in: [...KPI_ROSTER_ROLES] }, branchId: opts.branchId },
      select: { id: true, role: true, branchId: true },
      orderBy: { id: 'asc' },
    }),
    prisma.escalationRule.findMany({
      where: { active: true },
      select: { severity: true, slaHours: true, active: true },
    }),
    loadPhotoOccurrences(prisma, days, opts.branchId),
    loadInspectionOccurrences(prisma, days, opts.branchId),
    prisma.issue.findMany({
      where: { createdAt: { gte: bounds.start, lt: bounds.end }, branchId: opts.branchId },
      select: {
        id: true,
        branchId: true,
        assigneeEmployeeId: true,
        inspectionTaskId: true,
        questionKey: true,
        questionLabel: true,
        severity: true,
        status: true,
        createdAt: true,
        closedAt: true,
        verifiedAt: true,
      },
    }),
    prisma.kpiV2EmployeeSetting.findMany({ select: { employeeId: true, enabled: true } }),
  ]);
  const issues = issueRows.map(
    (i): KpiV2Issue => ({
      id: i.id,
      branchId: i.branchId,
      assigneeEmployeeId: i.assigneeEmployeeId,
      taskOccurrenceId: inspections.occurrenceByTaskId.get(i.inspectionTaskId ?? '') ?? null,
      questionKey: i.questionKey,
      questionLabel: i.questionLabel,
      severity: i.severity,
      createdAt: i.createdAt,
      resolvedAt: i.status === 'closed' || i.status === 'verified' ? i.closedAt ?? i.verifiedAt : null,
    })
  );
  return {
    period,
    periodStart: days.from,
    periodEnd: days.to,
    periodEndsAt: bounds.end,
    asOf: opts.asOf ?? new Date(),
    branches,
    employees,
    kpi: resolveKpiSwitch(employees, settings, duty.people),
    occurrences: [...photos, ...inspections.occurrences],
    owners: new Map(ownerRows.map((r) => [r.taskOccurrenceId, r.employeeId])),
    issues,
    rules,
    duty,
  };
}

export function kpiV2ContentHash(result: KpiV2Result): string {
  return createHash('sha256').update(JSON.stringify(result)).digest('hex');
}

/**
 * Store one result. A changed result gets the next revision. While the period is running the row is
 * replaced; once it has ended each revision is kept, so a late QC review leaves a trace.
 */
export async function saveKpiV2Result(
  prisma: PrismaClient,
  result: KpiV2Result,
  asOf: Date
): Promise<{ revision: number; changed: boolean }> {
  const contentHash = kpiV2ContentHash(result);
  const latest = await prisma.kpiV2Result.findFirst({
    where: { resultId: result.resultId },
    orderBy: { revision: 'desc' },
    select: { id: true, revision: true, contentHash: true, periodEnded: true },
  });
  const stamp = { generatedAt: new Date(), dataThrough: asOf };
  if (latest?.contentHash === contentHash) {
    await prisma.kpiV2Result.update({ where: { id: latest.id }, data: stamp });
    return { revision: latest.revision, changed: false };
  }
  const revision = (latest?.revision ?? 0) + 1;
  const data = {
    ...stamp,
    resultId: result.resultId,
    scope: result.scope,
    subjectId: result.subjectId,
    branchId: result.branchId,
    period: result.period,
    formulaVersion: result.formulaVersion,
    periodEnded: result.periodEnded,
    revision,
    contentHash,
    resultJson: JSON.stringify(result),
  };
  if (latest && !latest.periodEnded) await prisma.kpiV2Result.update({ where: { id: latest.id }, data });
  else await prisma.kpiV2Result.create({ data });
  return { revision, changed: true };
}

/**
 * Name an owner for each per-shift task whose window has not opened yet, and store it. Once a window
 * opens its owner is fixed. Adds the new owners to `input`.
 */
export async function assignTaskOwners(prisma: PrismaClient, input: KpiV2Input): Promise<number> {
  if (input.duty.state !== 'linked') return 0;
  const upcoming = input.occurrences.filter(
    (o) => o.scope === 'branch' && EMPLOYEE_PHOTO_CODES.includes(o.typeCode) && o.windowStartAt > input.asOf
  );
  if (!upcoming.length) return 0;
  const assignments = await prisma.kpiV2EmployeeAssignment.findMany({
    select: { employeeId: true, station: true, shift: true },
  });
  const rows = await prisma.photoCheckTask.findMany({
    where: {
      periodKey: { gte: input.periodStart, lte: input.periodEnd },
      windowStartAt: { gt: input.asOf },
      status: { in: OPEN },
      type: { code: { in: [...EMPLOYEE_PHOTO_CODES] } },
      assignee: { role: 'staff', status: 'active', photoCheckSetting: { required: true } },
    },
    select: { scheduleId: true, branchId: true, periodKey: true, assigneeEmployeeId: true },
  });
  const eligible = new Map<string, Set<string>>();
  for (const r of rows) {
    const id = `photo:${r.branchId}:${r.scheduleId}:${r.periodKey}`;
    eligible.set(id, (eligible.get(id) ?? new Set()).add(r.assigneeEmployeeId));
  }
  const current = input.owners ?? new Map<string, string>();
  const upcomingIds = new Set(upcoming.map((o) => o.taskOccurrenceId));
  const load = new Map<string, number>();
  const typeCode = new Map(input.occurrences.map((o) => [o.taskOccurrenceId, o.typeCode]));
  for (const [id, employeeId] of current) {
    if (upcomingIds.has(id)) continue;
    load.set(employeeId, (load.get(employeeId) ?? 0) + taskDifficulty(typeCode.get(id) ?? ''));
  }
  const next = distributeEmployeeTasks(upcoming, applyAssignments(input.duty, assignments), { eligible, current, load, kpi: input.kpi });
  let changed = 0;
  for (const o of upcoming) {
    const id = o.taskOccurrenceId;
    const employeeId = next.get(id);
    if (employeeId === current.get(id)) continue;
    changed += 1;
    if (employeeId) {
      await prisma.kpiV2TaskOwner.upsert({
        where: { taskOccurrenceId: id },
        create: { taskOccurrenceId: id, day: o.day, employeeId, assignedAt: input.asOf },
        update: { employeeId, assignedAt: input.asOf },
      });
      current.set(id, employeeId);
    } else {
      await prisma.kpiV2TaskOwner.delete({ where: { taskOccurrenceId: id } });
      current.delete(id);
    }
  }
  input.owners = current;
  return changed;
}

export async function computeAndStoreKpiV2(
  prisma: PrismaClient,
  period: string,
  opts: { asOf?: Date; duty?: DutySnapshot } = {}
): Promise<{ results: number; changed: number }> {
  if (isBeforeKpiV2Start(period)) return { results: 0, changed: 0 };
  const input = await loadKpiV2Input(prisma, period, opts);
  await assignTaskOwners(prisma, input);
  const results = computeKpiV2(input);
  // An HRM outage must not replace a good result with an empty one: keep it, and let its
  // `dataThrough` show how old it is.
  const keep =
    input.duty.state === 'unavailable'
      ? new Set(
          (await prisma.kpiV2Result.findMany({ where: { period }, select: { resultId: true } })).map((r) => r.resultId)
        )
      : null;
  let changed = 0;
  for (const result of results) {
    if (keep?.has(result.resultId)) continue;
    if ((await saveKpiV2Result(prisma, result, input.asOf)).changed) changed += 1;
  }
  return { results: results.length, changed };
}

export const KPI_V2_WATERMARK = 'kpi_v2_compute:v1';
const KPI_V2_INTERVAL_MS = 55 * 60_000;

/**
 * Hourly from cron: last month so late QC reviews are picked up, this month, and on its last day the next
 * one, so the first tasks of the month have owners before they open.
 */
export async function computeKpiV2IfDue(prisma: PrismaClient, now = new Date()) {
  if (!isKpiV2Enabled()) return null;
  const stamp = await prisma.appCronWatermark.findUnique({ where: { key: KPI_V2_WATERMARK } });
  if (stamp && now.getTime() - stamp.lastRunAt.getTime() < KPI_V2_INTERVAL_MS) return null;
  // Claimed first so an overlapping cron tick does not repeat the work.
  await prisma.appCronWatermark.upsert({
    where: { key: KPI_V2_WATERMARK },
    create: { key: KPI_V2_WATERMARK, lastRunAt: now },
    update: { lastRunAt: now },
  });
  const current = monthPeriodKey(now);
  const [y, m] = current.split('-').map(Number);
  const previous = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  const tomorrow = monthPeriodKey(new Date(now.getTime() + 86_400_000));
  const done: Record<string, { results: number; changed: number }> = {};
  for (const period of new Set([previous, current, tomorrow])) {
    if (!isBeforeKpiV2Start(period)) done[period] = await computeAndStoreKpiV2(prisma, period, { asOf: now });
  }
  return done;
}

export type StoredKpiV2 = KpiV2Result & { revision: number; generatedAt: string; dataThrough: string };

/** Latest revision of each result. */
export async function readKpiV2Results(
  prisma: PrismaClient,
  where: { period: string; scope?: string; branchId?: string; subjectId?: string }
): Promise<StoredKpiV2[]> {
  const rows = await prisma.kpiV2Result.findMany({ where, orderBy: [{ resultId: 'asc' }, { revision: 'desc' }] });
  const out: StoredKpiV2[] = [];
  let last = '';
  for (const row of rows) {
    if (row.resultId === last) continue;
    last = row.resultId;
    out.push({
      ...(JSON.parse(row.resultJson) as KpiV2Result),
      revision: row.revision,
      generatedAt: row.generatedAt.toISOString(),
      dataThrough: row.dataThrough.toISOString(),
    });
  }
  return out;
}
