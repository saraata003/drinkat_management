/**
 * KPI v2: deterministic, pure, and separate for branch, employee and leader. AI never writes here.
 * Rules and open decisions: docs/KPI_V2.md.
 */
import { slaMsForSeverity } from '@/lib/kpi-evidence';
import {
  MIN_SHIFT_OVERLAP_MS,
  shiftOverlapMs,
  type DutyDay,
  type DutySnapshot,
  type ResponsibilityPeriod,
} from '@/lib/kpi-v2-duty';

export const KPI_V2_API_VERSION = 2;
/** Change this whenever a rule, weight or minimum changes: it forces a new revision of every result. */
export const KPI_V2_FORMULA_VERSION = '2027.3';
export const KPI_V2_OFFICIAL_FROM = '2027-01-01';
/** Nothing before this month is calculated or stored. */
export const isBeforeKpiV2Start = (period: string) => period < KPI_V2_OFFICIAL_FROM.slice(0, 7);

/** Branch formula. Every part of a person's score uses it on that part's own tasks. */
export const KPI_V2_WEIGHTS = { on_time_execution: 50, approved_quality: 30, issue_resolution: 20 } as const;
export const KPI_V2_MINIMUMS = { on_time_execution: 10, approved_quality: 10, issue_resolution: 3 } as const;

/** Staff: their own named tasks, and the branch while they were on shift. */
export const KPI_V2_EMPLOYEE_WEIGHTS = { personal: 60, branchOnShift: 40 } as const;
/**
 * Leaders, for the dates they were responsible: shared branch work, their own administrative tasks, and
 * their team's named tasks and branch issues. No task is in two parts, and photos they send do not count.
 */
export const KPI_V2_LEADER_WEIGHTS = { branchQuality: 50, admin: 30, teamFollowUp: 20 } as const;
export type KpiPartKey = keyof typeof KPI_V2_EMPLOYEE_WEIGHTS | keyof typeof KPI_V2_LEADER_WEIGHTS;

/** `unknown`: nobody decided here and the HRM has not said whether the person is full time. */
export type KpiSwitch = 'on' | 'off' | 'unknown';

export type KpiScope = 'branch' | 'employee' | 'leader';
export type KpiV2ComponentKey = keyof typeof KPI_V2_WEIGHTS;

/**
 * OK with score 0 is a real zero. Every other code means `score` is null; a provisional number,
 * where there is one, is in `preliminaryScore` and must stay out of averages.
 */
export type KpiReasonCode =
  | 'OK'
  | 'NO_TASKS'
  | 'AWAITING_REVIEW'
  | 'INCOMPLETE'
  | 'SOURCE_UNAVAILABLE'
  | 'HRM_NOT_LINKED';

const LEADER_ROLES = ['manager', 'assistant_manager'];

export function isLeaderRole(role: string | null | undefined): boolean {
  return LEADER_ROLES.includes(role ?? '');
}

/**
 * Task scope from how the task is scheduled. A task aimed at nobody in particular is shared: the app
 * already lets the first teammate close it for the branch.
 */
export function classifyTaskScope(schedule: {
  role: string | null;
  namedEmployeeRole: string | null;
}): KpiScope {
  if (isLeaderRole(schedule.namedEmployeeRole) || isLeaderRole(schedule.role)) return 'leader';
  if (schedule.namedEmployeeRole || schedule.role) return 'employee';
  return 'branch';
}

/** Per-shift measurements that belong to one person once shifts are known. Shared until then. */
export const EMPLOYEE_PHOTO_CODES: readonly string[] = [
  'coffee_machine_calibration',
  'espresso_shot_weight',
  'portafilter_coffee_dose',
  'water_quality_tds',
  'grill_temperature_check',
];

/** How much one task weighs when sharing them out. Calibration is a whole procedure, the rest one reading. */
export const TASK_DIFFICULTY: Record<string, number> = { coffee_machine_calibration: 2 };
export const taskDifficulty = (typeCode: string) => TASK_DIFFICULTY[typeCode] ?? 1;

export type KpiOccurrence = {
  /** Stable: the same task on the same day keeps this id however often results are recalculated. */
  taskOccurrenceId: string;
  scope: KpiScope;
  typeCode: string;
  jobGroup: string | null;
  branchId: string;
  day: string;
  windowStartAt: Date;
  dueAt: Date;
  /** Set before the window for employee and leader tasks. Never inferred after a miss. */
  responsibleEmployeeId: string | null;
  performedByEmployeeId: string | null;
  submittedAt: Date | null;
  review: 'approved' | 'rejected' | 'pending' | null;
  /** 0-100, only for a reviewed check. */
  quality: number | null;
};

/**
 * Give each per-shift task one named owner among the people whose published shift covers it and whose
 * station matches, keeping task difficulty per published hour level. Run it before the window opens and store the outcome; a miss without a stored owner
 * stays a branch miss. An owner already named is kept while they are still on that shift.
 */
export function distributeEmployeeTasks(
  occurrences: KpiOccurrence[],
  duty: DutySnapshot,
  opts: {
    /** People the app sent each task to. Without it, anyone on shift in the branch. */
    eligible?: Map<string, Set<string>>;
    current?: Map<string, string>;
    /** Difficulty each person already owns this period. */
    load?: Map<string, number>;
    /** Only people switched on get named tasks. Without it, anyone eligible. */
    kpi?: Map<string, KpiSwitch>;
  } = {}
): Map<string, string> {
  const owners = new Map<string, string>();
  if (duty.state !== 'linked') return owners;
  const load = new Map(opts.load);
  const hours = new Map<string, number>();
  for (const d of duty.employeeDays) {
    if (d.status !== 'working' || !d.shiftStartAt || !d.shiftEndAt) continue;
    const shift = (d.shiftEndAt.getTime() - d.shiftStartAt.getTime()) / 3_600_000;
    hours.set(d.employeeId, (hours.get(d.employeeId) ?? 0) + shift);
  }
  const ordered = occurrences
    .filter((o) => o.scope === 'branch' && EMPLOYEE_PHOTO_CODES.includes(o.typeCode))
    .sort(
      (a, b) =>
        a.windowStartAt.getTime() - b.windowStartAt.getTime() || a.taskOccurrenceId.localeCompare(b.taskOccurrenceId)
    );
  for (const o of ordered) {
    const weight = taskDifficulty(o.typeCode);
    const loadAfter = (id: string) => ((load.get(id) ?? 0) + weight) / (hours.get(id) || 1);
    const candidates = duty.employeeDays
      .filter(
        (d) =>
          d.branchId === o.branchId &&
          (!opts.kpi || opts.kpi.get(d.employeeId) === 'on') &&
          (!opts.eligible || opts.eligible.get(o.taskOccurrenceId)?.has(d.employeeId)) &&
          (!o.jobGroup || !d.jobGroup || d.jobGroup === o.jobGroup) &&
          shiftOverlapMs(d, o.windowStartAt, o.dueAt) >= MIN_SHIFT_OVERLAP_MS
      )
      .map((d) => d.employeeId)
      .sort((a, b) => loadAfter(a) - loadAfter(b) || a.localeCompare(b));
    const current = opts.current?.get(o.taskOccurrenceId);
    const owner = current && candidates.includes(current) ? current : candidates[0];
    if (!owner) continue;
    owners.set(o.taskOccurrenceId, owner);
    load.set(owner, (load.get(owner) ?? 0) + weight);
  }
  return owners;
}

export type ExclusionCode =
  | 'NOT_DUE_YET'
  | 'BRANCH_CLOSED'
  | 'ON_LEAVE'
  | 'HOLIDAY'
  | 'NOT_SCHEDULED'
  | 'OUTSIDE_SHIFT'
  | 'DUTY_UNKNOWN';

type DutyIndex = {
  state: DutySnapshot['state'];
  branch: Map<string, boolean>;
  employee: Map<string, DutyDay[]>;
};

function indexDuty(duty: DutySnapshot): DutyIndex {
  const employee = new Map<string, DutyDay[]>();
  for (const d of duty.employeeDays) {
    const list = employee.get(d.employeeId) ?? [];
    list.push(d);
    employee.set(d.employeeId, list);
  }
  return {
    state: duty.state,
    branch: new Map(duty.branchDays.map((d) => [`${d.branchId}:${d.day}`, d.open])),
    employee,
  };
}

export function exclusionFor(o: KpiOccurrence, duty: DutyIndex, asOf: Date): ExclusionCode | null {
  if (o.dueAt > asOf) return 'NOT_DUE_YET';
  if (duty.state !== 'linked') return null;
  const open = duty.branch.get(`${o.branchId}:${o.day}`);
  if (open === false) return 'BRANCH_CLOSED';
  if (o.scope === 'branch') return open === undefined ? 'DUTY_UNKNOWN' : null;
  const days = duty.employee.get(o.responsibleEmployeeId ?? '') ?? [];
  if (days.some((d) => shiftOverlapMs(d, o.windowStartAt, o.dueAt) >= MIN_SHIFT_OVERLAP_MS)) return null;
  const today = days.find((d) => d.day === o.day);
  if (!today) return 'DUTY_UNKNOWN';
  if (today.status === 'leave') return 'ON_LEAVE';
  if (today.status === 'holiday') return 'HOLIDAY';
  if (today.status === 'not_scheduled') return 'NOT_SCHEDULED';
  return 'OUTSIDE_SHIFT';
}

export type KpiV2Issue = {
  id: string;
  branchId: string | null;
  assigneeEmployeeId: string | null;
  taskOccurrenceId: string | null;
  questionKey: string;
  questionLabel: string;
  severity: string;
  createdAt: Date;
  resolvedAt: Date | null;
};

/** The same problem reported again while the first report is still open is one violation, not two. */
export function mergeRepeatedReports(issues: KpiV2Issue[]): KpiV2Issue[] {
  const kept: KpiV2Issue[] = [];
  const last = new Map<string, KpiV2Issue>();
  for (const issue of [...issues].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id)
  )) {
    const key = `${issue.branchId}:${issue.questionKey}`;
    const previous = issue.questionKey ? last.get(key) : undefined;
    if (previous && (!previous.resolvedAt || previous.resolvedAt >= issue.createdAt)) continue;
    last.set(key, issue);
    kept.push(issue);
  }
  return kept;
}

type SlaRule = { severity: string; slaHours: number; active: boolean };

export type KpiV2Component = {
  key: KpiV2ComponentKey;
  weight: number;
  score: number | null;
  evidenceCount: number;
  minimumEvidence: number;
  /** false: below the minimum, so it is left out and its weight is shared by the others. */
  counted: boolean;
};

export type KpiV2Counts = {
  required: number;
  completed: number;
  completedOnTime: number;
  completedLate: number;
  missed: number;
  reviewed: number;
  approved: number;
  rejected: number;
  pendingQc: number;
  notDueYet: number;
  excluded: number;
};

export type KpiV2Evaluation = {
  score: number | null;
  preliminaryScore: number | null;
  reasonCode: KpiReasonCode;
  components: KpiV2Component[];
  counts: KpiV2Counts;
  /** All 0-1, or null when there is nothing to measure. */
  evidenceCoverage: { formulaWeight: number; qcReviewed: number | null; dutyKnown: number | null };
};

const round1 = (n: number) => Math.round(n * 10) / 10;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

function evaluate(
  occurrences: KpiOccurrence[],
  issues: KpiV2Issue[],
  ctx: { duty: DutyIndex; asOf: Date; periodEnded: boolean; rules: SlaRule[] }
): KpiV2Evaluation {
  const counts: KpiV2Counts = {
    required: 0,
    completed: 0,
    completedOnTime: 0,
    completedLate: 0,
    missed: 0,
    reviewed: 0,
    approved: 0,
    rejected: 0,
    pendingQc: 0,
    notDueYet: 0,
    excluded: 0,
  };
  let dutyUnknown = 0;
  let qualitySum = 0;
  let qualityCount = 0;
  for (const o of occurrences) {
    const exclusion = exclusionFor(o, ctx.duty, ctx.asOf);
    if (exclusion === 'NOT_DUE_YET') {
      counts.notDueYet += 1;
      continue;
    }
    if (exclusion) {
      counts.excluded += 1;
      if (exclusion === 'DUTY_UNKNOWN') dutyUnknown += 1;
      continue;
    }
    counts.required += 1;
    if (!o.submittedAt) {
      counts.missed += 1;
      continue;
    }
    counts.completed += 1;
    // A rejected photo was still sent on time. The rejection lowers quality only.
    if (o.submittedAt <= o.dueAt) counts.completedOnTime += 1;
    else counts.completedLate += 1;
    if (o.review === 'approved') counts.approved += 1;
    else if (o.review === 'rejected') counts.rejected += 1;
    else counts.pendingQc += 1;
    if (o.quality != null && (o.review === 'approved' || o.review === 'rejected')) {
      qualitySum += o.quality;
      qualityCount += 1;
    }
  }
  counts.reviewed = counts.approved + counts.rejected;

  // Open and still inside its time limit: too early to judge either way.
  const judged = issues
    .map((i) => {
      const deadline = i.createdAt.getTime() + slaMsForSeverity(i.severity, ctx.rules);
      if (i.resolvedAt && i.resolvedAt <= ctx.asOf) return i.resolvedAt.getTime() <= deadline;
      return ctx.asOf.getTime() > deadline ? false : null;
    })
    .filter((v): v is boolean => v !== null);

  const component = (key: KpiV2ComponentKey, sum: number, n: number): KpiV2Component => ({
    key,
    weight: KPI_V2_WEIGHTS[key],
    score: n ? round1((sum / n) * 100) : null,
    evidenceCount: n,
    minimumEvidence: KPI_V2_MINIMUMS[key],
    counted: n >= KPI_V2_MINIMUMS[key],
  });
  const raw = [
    { sum: counts.completedOnTime, c: component('on_time_execution', counts.completedOnTime, counts.required) },
    { sum: qualitySum / 100, c: component('approved_quality', qualitySum / 100, qualityCount) },
    {
      sum: judged.filter(Boolean).length,
      c: component('issue_resolution', judged.filter(Boolean).length, judged.length),
    },
  ];
  const weighted = (parts: typeof raw) => {
    const weight = parts.reduce((s, p) => s + p.c.weight, 0);
    if (!weight) return null;
    return round1((parts.reduce((s, p) => s + (p.sum / p.c.evidenceCount) * p.c.weight, 0) / weight) * 100);
  };
  const counted = raw.filter((p) => p.c.counted);
  const enough = raw[0].c.counted;
  // Without any due task there is no number at all: issues alone are only a fifth of the formula.
  const total = enough
    ? weighted(counted)
    : counts.required
      ? weighted(raw.filter((p) => p.c.evidenceCount > 0))
      : null;
  const nothing = raw.every((p) => p.c.evidenceCount === 0);

  let reasonCode: KpiReasonCode = 'OK';
  if (ctx.duty.state === 'unavailable') reasonCode = 'SOURCE_UNAVAILABLE';
  else if (nothing && !counts.notDueYet && !dutyUnknown) reasonCode = 'NO_TASKS';
  else if (ctx.duty.state === 'not_linked') reasonCode = 'HRM_NOT_LINKED';
  else if (!ctx.periodEnded || counts.notDueYet > 0 || dutyUnknown > 0) reasonCode = 'INCOMPLETE';
  else if (counts.pendingQc > 0) reasonCode = 'AWAITING_REVIEW';
  else if (!enough) reasonCode = 'INCOMPLETE';

  const known = counts.required + counts.excluded - dutyUnknown;
  const due = counts.required + counts.excluded;
  return {
    score: reasonCode === 'OK' ? total : null,
    preliminaryScore: reasonCode === 'OK' ? null : total,
    reasonCode,
    components: raw.map((p) => p.c),
    counts,
    evidenceCoverage: {
      formulaWeight: round3(counted.reduce((s, p) => s + p.c.weight, 0) / 100),
      qcReviewed: counts.completed ? round3(counts.reviewed / counts.completed) : null,
      dutyKnown: ctx.duty.state !== 'linked' ? 0 : due ? round3(known / due) : null,
    },
  };
}

export type KpiPart = Pick<
  KpiV2Evaluation,
  'score' | 'preliminaryScore' | 'reasonCode' | 'counts' | 'evidenceCoverage'
> & { key: KpiPartKey; weight: number };

const REASON_ORDER: KpiReasonCode[] = ['SOURCE_UNAVAILABLE', 'HRM_NOT_LINKED', 'INCOMPLETE', 'AWAITING_REVIEW'];

/** Weighted parts of a person's score. A part with nothing to measure leaves the whole incomplete, never zero. */
function combineParts(list: { key: KpiPartKey; weight: number; result: KpiV2Evaluation }[]) {
  const reasonCode: KpiReasonCode = list.every((p) => p.result.reasonCode === 'OK')
    ? 'OK'
    : REASON_ORDER.find((code) => list.some((p) => p.result.reasonCode === code)) ?? 'INCOMPLETE';
  const numbers = list.map((p) => p.result.score ?? p.result.preliminaryScore);
  const total = numbers.some((n) => n == null)
    ? null
    : round1(list.reduce((sum, p, i) => sum + numbers[i]! * p.weight, 0) / 100);
  const weakest = (key: 'qcReviewed' | 'dutyKnown') => {
    const known = list.map((p) => p.result.evidenceCoverage[key]).filter((n): n is number => n != null);
    return known.length ? Math.min(...known) : null;
  };
  return {
    score: reasonCode === 'OK' ? total : null,
    preliminaryScore: reasonCode === 'OK' ? null : total,
    reasonCode,
    evidenceCoverage: {
      formulaWeight: round3(list.reduce((sum, p) => sum + p.result.evidenceCoverage.formulaWeight * p.weight, 0) / 100),
      qcReviewed: weakest('qcReviewed'),
      dutyKnown: weakest('dutyKnown'),
    },
    parts: list.map(
      ({ key, weight, result }): KpiPart => ({
        key,
        weight,
        score: result.score,
        preliminaryScore: result.preliminaryScore,
        reasonCode: result.reasonCode,
        counts: result.counts,
        evidenceCoverage: result.evidenceCoverage,
      })
    ),
  };
}

export type CriticalAlert = {
  issueId: string;
  taskOccurrenceId: string | null;
  questionKey: string;
  label: string;
  openedAt: string;
  resolvedAt: string | null;
};

export type KpiV2Result = KpiV2Evaluation & {
  /** Stable per subject and period. */
  resultId: string;
  scope: KpiScope;
  subjectId: string;
  branchId: string;
  period: string;
  periodStart: string;
  periodEnd: string;
  periodEnded: boolean;
  /** `archive` before 1/1/2027: kept for reference, never an official rating. */
  track: 'official' | 'archive';
  formulaVersion: string;
  /** false: KPI is off for this person. Their work counts on the branch and they get no score. */
  rated: boolean;
  /** People with KPI on: what `score` is made of. `counts` and `components` are their own tasks. */
  parts: KpiPart[] | null;
  /** Shown whatever the score is, and never part of it. */
  criticalAlerts: CriticalAlert[];
  /** Shared branch tasks this person carried out. Recorded, not scored. */
  sharedTasksPerformed: { completed: number; approved: number; rejected: number } | null;
  responsibilityPeriods: (ResponsibilityPeriod & {
    branchScore: number | null;
    branchPreliminaryScore: number | null;
    branchReasonCode: KpiReasonCode;
    branchCounts: KpiV2Counts;
    branchEvidenceCoverage: KpiV2Evaluation['evidenceCoverage'];
  })[];
};

export type KpiV2Input = {
  period: string;
  periodStart: string;
  periodEnd: string;
  /** First instant after the period. */
  periodEndsAt: Date;
  asOf: Date;
  branches: { id: string }[];
  employees: { id: string; role: string; branchId: string }[];
  /** Missing means unknown. */
  kpi: Map<string, KpiSwitch>;
  occurrences: KpiOccurrence[];
  /** Owners stored before the task window, by taskOccurrenceId. */
  owners?: Map<string, string>;
  issues: KpiV2Issue[];
  rules: SlaRule[];
  duty: DutySnapshot;
};

/**
 * One entry per task, with the owner stored before its window applied. When a colleague did it first,
 * it counts on the branch: the owner neither gains from their work nor loses by it.
 */
function resolveOccurrences(input: KpiV2Input): KpiOccurrence[] {
  const byId = new Map<string, KpiOccurrence>();
  for (const o of input.occurrences) {
    if (byId.has(o.taskOccurrenceId)) continue;
    const owner = input.owners?.get(o.taskOccurrenceId);
    byId.set(
      o.taskOccurrenceId,
      owner && o.scope === 'branch' && (!o.performedByEmployeeId || o.performedByEmployeeId === owner)
        ? { ...o, scope: 'employee', responsibleEmployeeId: owner } : o
    );
  }
  return [...byId.values()];
}

/** Per-task view of the same rules, sorted by id so it can be paged. */
export function taskEvidence(input: KpiV2Input) {
  const duty = indexDuty(input.duty);
  return resolveOccurrences(input)
    .sort((a, b) => (a.taskOccurrenceId < b.taskOccurrenceId ? -1 : 1))
    .map((o) => {
      const excludedBecause = exclusionFor(o, duty, input.asOf);
      return {
        ...o,
        onTime: o.submittedAt ? o.submittedAt <= o.dueAt : null,
        counted: excludedBecause === null,
        excludedBecause,
      };
    });
}

export function computeKpiV2(input: KpiV2Input): KpiV2Result[] {
  const duty = indexDuty(input.duty);
  const ctx = { duty, asOf: input.asOf, periodEnded: input.asOf >= input.periodEndsAt, rules: input.rules };
  const occurrences = resolveOccurrences(input);
  const issues = mergeRepeatedReports(input.issues);
  const shared = occurrences.filter((o) => o.scope === 'branch');

  const base = (scope: KpiScope, subjectId: string, branchId: string) => ({
    resultId: `${scope}:${subjectId}:${input.period}`,
    scope,
    subjectId,
    branchId,
    period: input.period,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    periodEnded: ctx.periodEnded,
    track: input.periodStart >= KPI_V2_OFFICIAL_FROM ? ('official' as const) : ('archive' as const),
    formulaVersion: KPI_V2_FORMULA_VERSION,
  });
  const alerts = (list: KpiV2Issue[]): CriticalAlert[] =>
    list
      .filter((i) => i.severity === 'critical')
      .map((i) => ({
        issueId: i.id,
        taskOccurrenceId: i.taskOccurrenceId,
        questionKey: i.questionKey,
        label: i.questionLabel,
        openedAt: i.createdAt.toISOString(),
        resolvedAt: i.resolvedAt?.toISOString() ?? null,
      }));

  /** Each leader answers only for the branch days they were responsible for. */
  const responsibility = (match: (p: ResponsibilityPeriod) => boolean) =>
    input.duty.responsibilityPeriods.filter(match).map((p) => {
      const from = p.from > input.periodStart ? p.from : input.periodStart;
      const to = p.to < input.periodEnd ? p.to : input.periodEnd;
      const part = evaluate(
        shared.filter((o) => o.branchId === p.branchId && o.day >= from && o.day <= to),
        issues.filter((i) => {
          const day = ammanDay(i.createdAt);
          return i.branchId === p.branchId && day >= from && day <= to;
        }),
        ctx
      );
      return {
        ...p,
        from,
        to,
        branchScore: part.score,
        branchPreliminaryScore: part.preliminaryScore,
        branchReasonCode: part.reasonCode,
        branchCounts: part.counts,
        branchEvidenceCoverage: part.evidenceCoverage,
      };
    });
  const inPeriod = (p: ResponsibilityPeriod) => p.from <= input.periodEnd && p.to >= input.periodStart;

  /** Shared tasks and issues of the branch while this person was on shift there. */
  const branchOnShift = (employeeId: string) => {
    const shifts = (duty.employee.get(employeeId) ?? []).filter((d) => d.status === 'working');
    const at = (d: DutyDay, branchId: string | null) => !d.branchId || d.branchId === branchId;
    return evaluate(
      shared.filter((o) =>
        shifts.some((d) => at(d, o.branchId) && shiftOverlapMs(d, o.windowStartAt, o.dueAt) >= MIN_SHIFT_OVERLAP_MS)
      ),
      issues.filter(
        (i) =>
          // Already in the personal part when it is assigned to them.
          i.assigneeEmployeeId !== employeeId &&
          shifts.some(
            (d) =>
              at(d, i.branchId) &&
              d.shiftStartAt &&
              d.shiftEndAt &&
              i.createdAt >= d.shiftStartAt &&
              i.createdAt < d.shiftEndAt
          )
      ),
      ctx
    );
  };

  /** The branch during a leader's own dates, and their team's named tasks with the branch issues. */
  const leadership = (employeeId: string) => {
    const periods = input.duty.responsibilityPeriods.filter((p) => p.employeeId === employeeId && inPeriod(p));
    const covers = (branchId: string | null, day: string) =>
      periods.some((p) => p.branchId === branchId && day >= p.from && day <= p.to);
    return {
      branch: evaluate(shared.filter((o) => covers(o.branchId, o.day)), [], ctx),
      team: evaluate(
        occurrences.filter((o) => o.scope === 'employee' && covers(o.branchId, o.day)),
        issues.filter((i) => covers(i.branchId, ammanDay(i.createdAt))),
        ctx
      ),
    };
  };

  const personScore = (id: string, scope: KpiScope, personal: KpiV2Evaluation) => {
    const state = input.kpi.get(id) ?? 'unknown';
    if (state !== 'on') {
      const none = { parts: null, score: null, preliminaryScore: null };
      if (state === 'off') return { ...none, rated: false, reasonCode: 'NO_TASKS' as const };
      const reasonCode: KpiReasonCode =
        duty.state === 'unavailable' ? 'SOURCE_UNAVAILABLE' : duty.state === 'not_linked' ? 'HRM_NOT_LINKED' : 'INCOMPLETE';
      return { ...none, rated: true, reasonCode };
    }
    if (scope === 'leader') {
      const { branch, team } = leadership(id);
      const w = KPI_V2_LEADER_WEIGHTS;
      return {
        rated: true,
        ...combineParts([
          { key: 'branchQuality', weight: w.branchQuality, result: branch },
          { key: 'admin', weight: w.admin, result: personal },
          { key: 'teamFollowUp', weight: w.teamFollowUp, result: team },
        ]),
      };
    }
    const w = KPI_V2_EMPLOYEE_WEIGHTS;
    return {
      rated: true,
      ...combineParts([
        { key: 'personal', weight: w.personal, result: personal },
        { key: 'branchOnShift', weight: w.branchOnShift, result: branchOnShift(id) },
      ]),
    };
  };

  const branchResults = input.branches.map((b): KpiV2Result => {
    const own = issues.filter((i) => i.branchId === b.id);
    return {
      ...base('branch', b.id, b.id),
      ...evaluate(shared.filter((o) => o.branchId === b.id), own, ctx),
      rated: true,
      parts: null,
      criticalAlerts: alerts(own),
      sharedTasksPerformed: null,
      responsibilityPeriods: responsibility((p) => p.branchId === b.id && inPeriod(p)),
    };
  });

  const personResults = input.employees.map((e): KpiV2Result => {
    const scope: KpiScope = isLeaderRole(e.role) ? 'leader' : 'employee';
    const own = issues.filter((i) => i.assigneeEmployeeId === e.id);
    const personal = evaluate(
      occurrences.filter((o) => o.scope !== 'branch' && o.responsibleEmployeeId === e.id),
      // A leader's issues are judged once, with the rest of the branch's, in their team part.
      scope === 'leader' ? [] : own,
      ctx
    );
    const performed = shared.filter((o) => o.performedByEmployeeId === e.id && o.submittedAt);
    return {
      ...base(scope, e.id, e.branchId),
      ...personal,
      ...personScore(e.id, scope, personal),
      criticalAlerts: alerts(own),
      sharedTasksPerformed: {
        completed: performed.length,
        approved: performed.filter((o) => o.review === 'approved').length,
        rejected: performed.filter((o) => o.review === 'rejected').length,
      },
      responsibilityPeriods:
        scope === 'leader' ? responsibility((p) => p.employeeId === e.id && inPeriod(p)) : [],
    };
  });
  return [...branchResults, ...personResults];
}

const AMMAN_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman', dateStyle: 'short' });
export function ammanDay(d: Date): string {
  return AMMAN_DAY.format(d);
}
