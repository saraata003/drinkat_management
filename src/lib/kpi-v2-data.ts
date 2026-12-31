import { createHash } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { parseTemplateFields } from '@/lib/formTemplate';
import { kpiPeriodInstantBounds, KPI_ROSTER_ROLES, monthPeriodKey, photoPeriodKeysForKpi } from '@/lib/kpi-compute';
import { answerQualityParts } from '@/lib/kpi-engine';
import { withStations, type DutyPerson, type DutySnapshot } from '@/lib/kpi-v2-duty';
import { isKpiV2Enabled } from '@/lib/kpi-v2-enabled';
import {
  assignByResponsibility,
  photoOccurrenceId,
  responsibilityKey,
  type Responsibility,
  type TransferReason,
} from '@/lib/kpi-v2-responsibility';
import { loadMinimums } from '@/lib/kpi-v2-minimums';
import { loadDutySnapshot } from '@/lib/kpi-v2-hrm-client';
import {
  ammanDay,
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

export { isKpiV2Enabled };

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

/** An account made for trying things out. Its records stay, and it is in no result. */
export function isTestAccount(e: { name: string; email?: string | null }, chosen?: boolean | null): boolean {
  return chosen ?? (/^\s*(test|demo|تجربة)\b/i.test(e.name) || /^(test|demo)[\d._+-]*@/i.test(e.email ?? ''));
}

/** Station of each person: chosen by hand, else the only one they are responsible for on the responsibilities page. */
export function knownStations(
  assignments: { employeeId: string; station: string | null }[],
  responsibilities: Responsibility[]
): Map<string, string> {
  const stations = new Map<string, Set<string>>();
  for (const r of responsibilities) {
    stations.set(r.primaryEmployeeId, (stations.get(r.primaryEmployeeId) ?? new Set()).add(r.station));
  }
  const out = new Map([...stations].filter(([, s]) => s.size === 1).map(([id, s]) => [id, [...s][0]]));
  for (const a of assignments) if (a.station) out.set(a.employeeId, a.station);
  return out;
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
        submission: { select: { id: true, employeeId: true, submittedAt: true, status: true } },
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
    submission: { id: string; employeeId: string; submittedAt: Date; status: string } | null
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
      evidenceId: submission?.id ?? null,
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
  const [tasks, questionStations] = await Promise.all([
    prisma.inspectionTask.findMany({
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
      templateVersion: { select: { category: true, fieldsJson: true, templateId: true } },
      schedule: { select: { role: true, employee: { select: { role: true } } } },
    },
    orderBy: [{ submittedAt: 'asc' }, { id: 'asc' }],
    }),
    prisma.kpiV2QuestionStation.findMany({ select: { templateId: true, stationId: true } }),
  ]);
  // A form that is about one station belongs to it. One about several stays with the branch.
  const formStations = new Map<string, Set<string>>();
  for (const q of questionStations) {
    formStations.set(q.templateId, (formStations.get(q.templateId) ?? new Set()).add(q.stationId));
  }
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
    const stationsOfForm = formStations.get(t.templateVersion.templateId);
    byOccurrence.set(id, {
      taskOccurrenceId: id,
      scope,
      typeCode: `inspection_${t.templateVersion.category}`,
      jobGroup: stationsOfForm?.size === 1 ? [...stationsOfForm][0] : null,
      branchId: t.branchId,
      day: t.periodKey,
      windowStartAt: t.createdAt < t.dueAt ? t.createdAt : t.dueAt,
      dueAt: t.dueAt,
      responsibleEmployeeId: scope === 'branch' ? null : t.assigneeEmployeeId,
      performedByEmployeeId: isDone ? t.assigneeEmployeeId : null,
      submittedAt: isDone ? t.submittedAt : null,
      evidenceId: isDone ? t.submissionId : null,
      review,
      quality,
    });
  }
  return { occurrences: [...byOccurrence.values()], occurrenceByTaskId };
}

/** The month, and the night shift that runs into its first hours. The HRM answers 31 days at most a call. */
async function loadMonthDuty(prisma: PrismaClient, days: { from: string; to: string }, record?: boolean): Promise<DutySnapshot> {
  const eve = new Date(Date.parse(days.from) - 86_400_000).toISOString().slice(0, 10);
  const [month, before] = await Promise.all([
    loadDutySnapshot(prisma, days, record),
    loadDutySnapshot(prisma, { from: eve, to: eve }),
  ]);
  if (month.state !== 'linked') return month;
  const running = before.employeeDays.filter((d) => d.shiftEndAt && ammanDay(d.shiftEndAt) >= days.from);
  return { ...month, employeeDays: [...running, ...month.employeeDays] };
}

export async function loadKpiV2Input(
  prisma: PrismaClient,
  period: string,
  opts: { asOf?: Date; duty?: DutySnapshot; branchId?: string; recordSync?: boolean } = {}
): Promise<KpiV2Input> {
  const dayKeys = photoPeriodKeysForKpi(period);
  const bounds = kpiPeriodInstantBounds(period)!;
  const days = { from: dayKeys[0], to: dayKeys[dayKeys.length - 1] };
  const [duty, ownerRows, branches, employees, rules, photos, inspections, issueRows, settings, profiles, responsibilities, issueStations, minimums] = await Promise.all([
    opts.duty ?? loadMonthDuty(prisma, days, opts.recordSync),
    prisma.kpiV2TaskOwner.findMany({
      where: { day: { gte: days.from, lte: days.to } },
      select: { taskOccurrenceId: true, employeeId: true },
    }),
    prisma.branch.findMany({ where: { id: opts.branchId }, select: { id: true }, orderBy: { id: 'asc' } }),
    prisma.employee.findMany({
      where: { status: { not: 'terminated' }, role: { in: [...KPI_ROSTER_ROLES] }, branchId: opts.branchId },
      select: { id: true, name: true, role: true, branchId: true, user: { select: { email: true } } },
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
        events: { where: { toStatus: 'fixed' }, select: { createdAt: true }, orderBy: { createdAt: 'desc' }, take: 1 },
        responsibilityDecision: { select: { classification: true, approvedAt: true } },
      },
    }),
    prisma.kpiV2EmployeeSetting.findMany({ select: { employeeId: true, enabled: true } }),
    prisma.kpiV2EmployeeAssignment.findMany(),
    prisma.kpiV2Responsibility.findMany(),
    prisma.kpiV2IssueStation.findMany({
      where: { createdAt: { gte: bounds.start } },
      select: { issueId: true, stationId: true },
    }),
    loadMinimums(prisma),
  ]);
  const issueStation = new Map(issueStations.map((s) => [s.issueId, s.stationId]));
  const chosenTest = new Map(profiles.map((p) => [p.employeeId, p.testAccount]));
  const people = employees.filter(
    (e) => !isTestAccount({ name: e.name, email: e.user?.email }, chosenTest.get(e.id))
  );
  const stations = knownStations(profiles, responsibilities);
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
      // The last time the branch reported it fixed. A reopened one is open again.
      resolvedAt: ['fixed', 'verified', 'closed'].includes(i.status)
        ? i.events[0]?.createdAt ?? i.verifiedAt ?? i.closedAt
        : null,
      verified: i.status === 'verified' || i.status === 'closed',
      station: issueStation.get(i.id) ?? null,
      proven: i.responsibilityDecision?.classification === 'employee_error' && !!i.responsibilityDecision.approvedAt,
    })
  );
  return {
    period,
    periodStart: days.from,
    periodEnd: days.to,
    periodEndsAt: bounds.end,
    asOf: opts.asOf ?? new Date(),
    branches,
    employees: people.map(({ id, role, branchId }) => ({ id, role, branchId })),
    kpi: resolveKpiSwitch(people, settings, duty.people),
    occurrences: [...photos, ...inspections.occurrences],
    owners: new Map(ownerRows.map((r) => [r.taskOccurrenceId, r.employeeId])),
    issues,
    rules,
    minimums,
    duty: withStations(duty, stations),
  };
}

export function kpiV2ContentHash(result: KpiV2Result): string {
  return createHash('sha256').update(JSON.stringify(result)).digest('hex');
}

/** D1 takes at most 100 parameters a query, and a Worker a limited number of queries a run. */
async function inChunks<T>(rows: T[], size: number, run: (chunk: T[]) => Promise<unknown>) {
  for (let i = 0; i < rows.length; i += size) await run(rows.slice(i, i + size));
}

/**
 * Store results. A changed one gets the next revision. While the period is running its row is replaced;
 * once it has ended each revision is kept, so a late QC review leaves a trace. Returns how many changed.
 */
export async function saveKpiV2Results(
  prisma: PrismaClient,
  results: KpiV2Result[],
  period: string,
  asOf: Date
): Promise<number> {
  const latest = new Map<string, { id: string; revision: number; contentHash: string; periodEnded: boolean }>();
  for (const row of await prisma.kpiV2Result.findMany({
    where: { period },
    orderBy: { revision: 'asc' },
    select: { id: true, resultId: true, revision: true, contentHash: true, periodEnded: true },
  })) {
    latest.set(row.resultId, row);
  }
  const stamp = { generatedAt: new Date(), dataThrough: asOf };
  const same: string[] = [];
  const replaced: string[] = [];
  const created = results.flatMap((result) => {
    const contentHash = kpiV2ContentHash(result);
    const previous = latest.get(result.resultId);
    if (previous?.contentHash === contentHash) {
      same.push(previous.id);
      return [];
    }
    if (previous && !previous.periodEnded) replaced.push(previous.id);
    return [
      {
        ...stamp,
        resultId: result.resultId,
        scope: result.scope,
        subjectId: result.subjectId,
        branchId: result.branchId,
        period: result.period,
        formulaVersion: result.formulaVersion,
        periodEnded: result.periodEnded,
        revision: (previous?.revision ?? 0) + 1,
        contentHash,
        resultJson: JSON.stringify(result),
      },
    ];
  });
  await inChunks(same, 90, (ids) => prisma.kpiV2Result.updateMany({ where: { id: { in: ids } }, data: stamp }));
  // New rows first: a run that stops halfway leaves the older revision behind, never a gap.
  await inChunks(created, 7, (data) => prisma.kpiV2Result.createMany({ data }));
  await inChunks(replaced, 90, (ids) => prisma.kpiV2Result.deleteMany({ where: { id: { in: ids } } }));
  return created.length;
}

/**
 * Name an owner for each station task whose window has not opened yet, and store it. Once a window opens
 * its owner is fixed. Stations on the responsibilities page go to whoever is responsible and on duty;
 * elsewhere the per-shift measurements are shared out evenly. A move away from the person first
 * responsible, or from an earlier owner, is logged. Adds the new owners to `input`.
 */
export async function assignTaskOwners(prisma: PrismaClient, input: KpiV2Input): Promise<number> {
  if (input.duty.state !== 'linked') return 0;
  const responsibilities = await prisma.kpiV2Responsibility.findMany();
  const covered = new Set(responsibilities.map((r) => responsibilityKey(r.branchId, r.station)));
  const upcoming = input.occurrences.filter(
    (o) =>
      o.scope === 'branch' &&
      o.taskOccurrenceId.startsWith('photo:') &&
      o.windowStartAt > input.asOf &&
      (covered.has(responsibilityKey(o.branchId, o.jobGroup)) || EMPLOYEE_PHOTO_CODES.includes(o.typeCode))
  );
  if (!upcoming.length) return 0;
  const rows = await prisma.photoCheckTask.findMany({
    where: {
      periodKey: { gte: input.periodStart, lte: input.periodEnd },
      windowStartAt: { gt: input.asOf },
      status: { in: OPEN },
      assignee: { role: 'staff', status: 'active', photoCheckSetting: { required: true } },
    },
    select: { scheduleId: true, branchId: true, periodKey: true, assigneeEmployeeId: true },
  });
  const eligible = new Map<string, Set<string>>();
  for (const r of rows) {
    const id = photoOccurrenceId(r);
    const people = eligible.get(id);
    if (people) people.add(r.assigneeEmployeeId);
    else eligible.set(id, new Set([r.assigneeEmployeeId]));
  }
  const byRole = upcoming.filter((o) => covered.has(responsibilityKey(o.branchId, o.jobGroup)));
  const evenly = upcoming.filter((o) => !covered.has(responsibilityKey(o.branchId, o.jobGroup)));
  const next = assignByResponsibility(byRole, input.duty, responsibilities, eligible);

  const current = input.owners ?? new Map<string, string>();
  const upcomingIds = new Set(upcoming.map((o) => o.taskOccurrenceId));
  const load = new Map<string, number>();
  const typeCode = new Map(input.occurrences.map((o) => [o.taskOccurrenceId, o.typeCode]));
  for (const [id, employeeId] of current) {
    if (upcomingIds.has(id)) continue;
    load.set(employeeId, (load.get(employeeId) ?? 0) + taskDifficulty(typeCode.get(id) ?? ''));
  }
  for (const [id, employeeId] of distributeEmployeeTasks(evenly, input.duty, { eligible, current, load, kpi: input.kpi })) {
    next.set(id, { employeeId, shiftId: null, transfer: null });
  }

  const changed = upcoming.filter((o) => next.get(o.taskOccurrenceId)?.employeeId !== current.get(o.taskOccurrenceId));
  const moved = changed.flatMap((o) => {
    const assignment = next.get(o.taskOccurrenceId);
    const before = current.get(o.taskOccurrenceId);
    const from = before ?? assignment?.transfer?.from;
    if (!from) return [];
    const reason: TransferReason = assignment?.transfer?.from === from ? assignment.transfer.reason : 'REASSIGNED';
    return [
      {
        taskOccurrenceId: o.taskOccurrenceId,
        day: o.day,
        branchId: o.branchId,
        station: o.jobGroup,
        fromEmployeeId: from,
        toEmployeeId: assignment?.employeeId ?? null,
        reason,
        createdAt: input.asOf,
      },
    ];
  });
  await inChunks(
    changed.filter((o) => current.has(o.taskOccurrenceId)),
    90,
    (chunk) =>
      prisma.kpiV2TaskOwner.deleteMany({ where: { taskOccurrenceId: { in: chunk.map((o) => o.taskOccurrenceId) } } })
  );
  // One JSON parameter a chunk: a month of tasks for 500 people would be some 700 queries row by row.
  await inChunks(
    changed.filter((o) => next.has(o.taskOccurrenceId)),
    1000,
    (chunk) => {
      const rows = JSON.stringify(
        chunk.map((o) => {
          const { employeeId, shiftId } = next.get(o.taskOccurrenceId)!;
          return [o.taskOccurrenceId, o.day, employeeId, shiftId];
        })
      );
      return prisma.$executeRaw`
        INSERT INTO "KpiV2TaskOwner" ("taskOccurrenceId", "day", "employeeId", "shiftId", "assignedAt")
        SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), ${input.asOf}
        FROM json_each(${rows})`;
    }
  );
  await inChunks(moved, 10, (data) => prisma.kpiV2TaskTransfer.createMany({ data }));
  for (const o of changed) {
    const owner = next.get(o.taskOccurrenceId);
    if (owner) current.set(o.taskOccurrenceId, owner.employeeId);
    else current.delete(o.taskOccurrenceId);
  }
  input.owners = current;
  return changed.length;
}

export async function computeAndStoreKpiV2(
  prisma: PrismaClient,
  period: string,
  opts: { asOf?: Date; duty?: DutySnapshot } = {}
): Promise<{ results: number; changed: number }> {
  if (isBeforeKpiV2Start(period)) return { results: 0, changed: 0 };
  const input = await loadKpiV2Input(prisma, period, { ...opts, recordSync: true });
  await assignTaskOwners(prisma, input);
  const results = computeKpiV2(input);
  // Losing the HRM, by an outage or its settings, must not replace a good result with an empty one: keep it,
  // and let its `dataThrough` show how old it is.
  const keep =
    input.duty.state === 'linked'
      ? null
      : new Set(
          (input.duty.state === 'unavailable'
            ? await prisma.kpiV2Result.findMany({ where: { period }, select: { resultId: true } })
            : (await readKpiV2Results(prisma, { period })).filter((r) => (r.evidenceCoverage.dutyKnown ?? 0) > 0)
          ).map((r) => r.resultId)
        );
  const fresh = keep ? results.filter((r) => !keep.has(r.resultId)) : results;
  return { results: results.length, changed: await saveKpiV2Results(prisma, fresh, period, input.asOf) };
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
