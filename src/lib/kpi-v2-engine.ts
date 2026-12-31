/**
 * KPI v2: deterministic, pure, and separate for branch, employee and leader. AI never writes here.
 * Rules and open decisions: docs/KPI_V2.md.
 */
import { slaMsForSeverity } from '@/lib/kpi-evidence';
import {
  MIN_SHIFT_OVERLAP_MS,
  shiftOf,
  shiftOverlapMs,
  STATIONS,
  type DutyDay,
  type DutySnapshot,
  type ResponsibilityPeriod,
  type ShiftName,
} from '@/lib/kpi-v2-duty';
import { DEFAULT_MINIMUMS, minimumFor, type EvidenceMinimum, type KpiV2Minimums } from '@/lib/kpi-v2-minimums';

export const KPI_V2_API_VERSION = 2;
/** Change this whenever a rule, weight or minimum changes: it forces a new revision of every result. */
export const KPI_V2_FORMULA_VERSION = '2027.6';
export const KPI_V2_OFFICIAL_FROM = '2027-01-01';
/** First two weeks: results are watched and the rules adjusted. Nothing acts on them. */
export const KPI_V2_CALIBRATION = { from: '2027-01-01', to: '2027-01-14' } as const;
/** Nothing before this month is calculated or stored. */
export const isBeforeKpiV2Start = (period: string) => period < KPI_V2_OFFICIAL_FROM.slice(0, 7);

/** Company, branch, shift and station: the same formula on the tasks of each. */
export const KPI_V2_WEIGHTS = { on_time_execution: 50, approved_quality: 30, issue_resolution: 20 } as const;

/** Full-time staff. Execution counts in `ownTasks` only and quality in `stationQuality` only, so nothing counts twice. */
export const KPI_V2_EMPLOYEE_WEIGHTS = { ownTasks: 30, stationQuality: 30 } as const;
/** The rest of an employee's score: individual performance and discipline. The HRM adds it and works out the total. */
export const KPI_V2_HRM_WEIGHT = 40;
/** Branch managers, for the dates they were responsible. Photos they send are not part of it. */
export const KPI_V2_LEADER_WEIGHTS = { branchQuality: 50, teamFollowUp: 30, correctiveActions: 20 } as const;
export type KpiPartKey = keyof typeof KPI_V2_EMPLOYEE_WEIGHTS | keyof typeof KPI_V2_LEADER_WEIGHTS;

/** What each part of a person's score measures. The first component has to reach its minimum. */
const PART_FORMULAS = {
  ownTasks: { on_time_execution: 100 },
  stationQuality: { approved_quality: 70, issue_resolution: 30 },
  branchQuality: { approved_quality: 100 },
  teamFollowUp: { distribution: 50, on_time_execution: 50 },
  correctiveActions: { issue_resolution: 100 },
} as const satisfies Record<KpiPartKey, Partial<Record<KpiV2ComponentKey, number>>>;

/** `unknown`: nobody decided here and the HRM has not said whether the person is full time. */
export type KpiSwitch = 'on' | 'off' | 'unknown';

/** Who a task is aimed at. */
export type TaskScope = 'branch' | 'employee' | 'leader';
/** Whose result it is. */
export type KpiScope = 'company' | 'shift' | 'station' | TaskScope;
export type KpiV2ComponentKey = keyof typeof KPI_V2_WEIGHTS | 'distribution';

/** Why a number is missing or not final. Shown to people as Insufficient Data with these reasons. */
export type KpiGap =
  | 'PERIOD_RUNNING'
  | 'NO_PUBLISHED_SHIFT'
  | 'DUTY_UNKNOWN'
  | 'FEW_TASKS'
  | 'FEW_REVIEWED'
  | 'AWAITING_REVIEW'
  | 'STATION_UNKNOWN'
  | 'NO_TASKS_ASSIGNED'
  | 'NO_STATION_TASKS'
  | 'NO_RESPONSIBILITY_PERIOD'
  | 'KPI_UNDECIDED'
  | 'SOURCE_UNAVAILABLE'
  | 'HRM_NOT_LINKED';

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
}): TaskScope {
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
  scope: TaskScope;
  typeCode: string;
  jobGroup: string | null;
  branchId: string;
  day: string;
  windowStartAt: Date;
  dueAt: Date;
  /** Set before the window for employee and leader tasks. Never inferred after a miss. */
  responsibleEmployeeId: string | null;
  /** Owner named before the window, kept even when a colleague did the task. Set by the engine. */
  ownerId?: string | null;
  performedByEmployeeId: string | null;
  submittedAt: Date | null;
  review: 'approved' | 'rejected' | 'pending' | null;
  /** 0-100, only for a reviewed check. */
  quality: number | null;
  /** The submission that proves it, photo or form. */
  evidenceId?: string | null;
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
  /** When the branch reported it fixed. How long QC took to verify is not held against anybody. */
  resolvedAt: Date | null;
  /** QC confirmed the fix. */
  verified?: boolean;
  /** Station id. null: not known, so it stays with the branch. */
  station?: string | null;
  /** The assignee's responsibility was approved in the issue. Without it nobody is blamed personally. */
  proven?: boolean;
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

/** Where one violation stands against its time limit. `within_deadline` is still open and not judged yet. */
export type ViolationState = 'fixed_in_time' | 'fixed_late' | 'overdue' | 'within_deadline';
const VIOLATION_COUNTS = { fixed_in_time: 0, fixed_late: 0, overdue: 0, within_deadline: 0 };

function judgeViolation(i: KpiV2Issue, asOf: Date, rules: SlaRule[]): { state: ViolationState; deadline: Date } {
  const deadline = new Date(i.createdAt.getTime() + slaMsForSeverity(i.severity, rules));
  if (i.resolvedAt && i.resolvedAt <= asOf) return { deadline, state: i.resolvedAt <= deadline ? 'fixed_in_time' : 'fixed_late' };
  return { deadline, state: asOf > deadline ? 'overdue' : 'within_deadline' };
}

/**
 * not_applicable: there was nothing to measure, so nothing is missing. awaiting: it is on its way (QC review,
 * a window or a time limit still open). missing: the HRM has not sent what is needed. too_few: below the minimum.
 */
export type ComponentState = 'counted' | 'too_few' | 'awaiting' | 'missing' | 'not_applicable';

export type KpiV2Component = {
  key: KpiV2ComponentKey;
  weight: number;
  score: number | null;
  evidenceCount: number;
  minimumEvidence: number;
  /** false: below the minimum, so it is left out and its weight is shared by the others. */
  counted: boolean;
  state: ComponentState;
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
  /** notApplicable + dutyUnknown. */
  excluded: number;
  /** Leave, holiday, day off, outside the shift, branch closed: nothing was asked. */
  notApplicable: number;
  /** The HRM has not said whether anybody was on duty. */
  dutyUnknown: number;
};

export type KpiV2Evaluation = {
  score: number | null;
  preliminaryScore: number | null;
  reasonCode: KpiReasonCode;
  components: KpiV2Component[];
  counts: KpiV2Counts;
  gaps: KpiGap[];
  /** 0-100, from the evidence QC reviewed. Never mixed with being on time. */
  evidenceQuality: number | null;
  violations: Record<ViolationState, number>;
  /** All 0-1, or null when there is nothing to measure. */
  evidenceCoverage: { formulaWeight: number | null; qcReviewed: number | null; dutyKnown: number | null };
};

const round1 = (n: number) => Math.round(n * 10) / 10;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

type EvalContext = { duty: DutyIndex; asOf: Date; periodEnded: boolean; rules: SlaRule[]; minimums: KpiV2Minimums };
type Weights = Partial<Record<KpiV2ComponentKey, number>>;

const FEW: Record<KpiV2ComponentKey, KpiGap> = {
  on_time_execution: 'FEW_TASKS',
  approved_quality: 'FEW_REVIEWED',
  issue_resolution: 'FEW_TASKS',
  distribution: 'FEW_TASKS',
};

/**
 * One result from tasks and issues. The first weight is the anchor: without enough evidence for
 * it there is no final number. Any other component below its minimum is left out and its weight is shared,
 * so having no violations is never a shortfall.
 */
function evaluate(
  occurrences: KpiOccurrence[],
  issues: KpiV2Issue[],
  ctx: EvalContext,
  weights: Weights = KPI_V2_WEIGHTS,
  minimum: EvidenceMinimum = minimumFor(ctx.minimums, 'area')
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
    notApplicable: 0,
    dutyUnknown: 0,
  };
  let qualitySum = 0;
  let qualityCount = 0;
  let shareable = 0;
  let shared = 0;
  for (const o of occurrences) {
    const exclusion = exclusionFor(o, ctx.duty, ctx.asOf);
    if (exclusion === 'NOT_DUE_YET') {
      counts.notDueYet += 1;
      continue;
    }
    if (exclusion) {
      counts.excluded += 1;
      if (exclusion === 'DUTY_UNKNOWN') counts.dutyUnknown += 1;
      else counts.notApplicable += 1;
      continue;
    }
    counts.required += 1;
    if (o.scope !== 'leader') {
      shareable += 1;
      if (o.ownerId || o.responsibleEmployeeId) shared += 1;
    }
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
  const violations = { ...VIOLATION_COUNTS };
  for (const i of issues) violations[judgeViolation(i, ctx.asOf, ctx.rules).state] += 1;

  const evidence: Record<KpiV2ComponentKey, { sum: number; n: number }> = {
    on_time_execution: { sum: counts.completedOnTime, n: counts.required },
    approved_quality: { sum: qualitySum / 100, n: qualityCount },
    issue_resolution: {
      sum: violations.fixed_in_time,
      n: violations.fixed_in_time + violations.fixed_late + violations.overdue,
    },
    distribution: { sum: shared, n: shareable },
  };
  const minimumEvidence: Record<KpiV2ComponentKey, number> = {
    on_time_execution: minimum.tasks,
    approved_quality: minimum.reviews,
    issue_resolution: minimum.violations,
    distribution: minimum.tasks,
  };
  const stateOf = (key: KpiV2ComponentKey, n: number): ComponentState => {
    if (n >= minimumEvidence[key]) return 'counted';
    if (key === 'issue_resolution') return violations.within_deadline ? 'awaiting' : n ? 'too_few' : 'not_applicable';
    if (key === 'approved_quality' && counts.pendingQc) return 'awaiting';
    if (counts.dutyUnknown) return 'missing';
    if (counts.notDueYet) return 'awaiting';
    return n ? 'too_few' : 'not_applicable';
  };
  const raw = (Object.entries(weights) as [KpiV2ComponentKey, number][]).map(([key, weight]) => {
    const { sum, n } = evidence[key];
    const component: KpiV2Component = {
      key,
      weight,
      score: n ? round1((sum / n) * 100) : null,
      evidenceCount: n,
      minimumEvidence: minimumEvidence[key],
      counted: n >= minimumEvidence[key],
      state: stateOf(key, n),
    };
    return { sum, c: component };
  });
  const weighted = (parts: typeof raw) => {
    const weight = parts.reduce((s, p) => s + p.c.weight, 0);
    if (!weight) return null;
    return round1((parts.reduce((s, p) => s + (p.sum / p.c.evidenceCount) * p.c.weight, 0) / weight) * 100);
  };
  const anchor = raw[0].c;
  const counted = raw.filter((p) => p.c.counted);
  const total = anchor.counted
    ? weighted(counted)
    : anchor.evidenceCount
      ? weighted(raw.filter((p) => p.c.evidenceCount > 0))
      : null;

  const gaps: KpiGap[] = [];
  if (ctx.duty.state === 'unavailable') gaps.push('SOURCE_UNAVAILABLE');
  if (ctx.duty.state === 'not_linked') gaps.push('HRM_NOT_LINKED');
  if (!ctx.periodEnded || counts.notDueYet) gaps.push('PERIOD_RUNNING');
  if (counts.dutyUnknown) gaps.push('DUTY_UNKNOWN');
  // Late QC review never lowers a score. It only holds the final number while too few checks are reviewed.
  const nothing =
    raw.every((p) => p.c.evidenceCount === 0) &&
    !counts.required && !counts.notDueYet && !counts.dutyUnknown && !violations.within_deadline;
  if (!anchor.counted && !nothing) {
    gaps.push(anchor.key === 'approved_quality' && counts.pendingQc ? 'AWAITING_REVIEW' : FEW[anchor.key]);
  }

  let reasonCode: KpiReasonCode = 'OK';
  if (gaps.includes('SOURCE_UNAVAILABLE')) reasonCode = 'SOURCE_UNAVAILABLE';
  else if (nothing) reasonCode = 'NO_TASKS';
  else if (gaps.includes('HRM_NOT_LINKED')) reasonCode = 'HRM_NOT_LINKED';
  else if (gaps.length) reasonCode = gaps.every((g) => g === 'AWAITING_REVIEW') ? 'AWAITING_REVIEW' : 'INCOMPLETE';

  const known = counts.required + counts.notApplicable;
  const due = counts.required + counts.excluded;
  // What there was nothing of is not missing, and few violations is good news, not thin evidence.
  const expected = raw
    .filter((p) => p.c.counted || (p.c.key !== 'issue_resolution' && p.c.state !== 'not_applicable'))
    .reduce((s, p) => s + p.c.weight, 0);
  return {
    score: reasonCode === 'OK' ? total : null,
    preliminaryScore: reasonCode === 'OK' ? null : total,
    reasonCode,
    gaps,
    components: raw.map((p) => p.c),
    counts,
    evidenceQuality: qualityCount ? round1(qualitySum / qualityCount) : null,
    violations,
    evidenceCoverage: {
      formulaWeight: expected ? round3(counted.reduce((s, p) => s + p.c.weight, 0) / expected) : null,
      qcReviewed: counts.completed ? round3(counts.reviewed / counts.completed) : null,
      dutyKnown: ctx.duty.state !== 'linked' ? 0 : due ? round3(known / due) : null,
    },
  };
}

export type KpiPart = KpiV2Evaluation & {
  key: KpiPartKey;
  weight: number;
  /** false: too few violations to judge, so the weight is shared by the other parts. */
  counted: boolean;
};

/** A person has to have work to be rated on. Which kind was not there. */
const NOTHING: Partial<Record<KpiPartKey, KpiGap>> = { ownTasks: 'NO_TASKS_ASSIGNED', stationQuality: 'NO_STATION_TASKS' };

const REASON_ORDER: KpiReasonCode[] = ['SOURCE_UNAVAILABLE', 'HRM_NOT_LINKED', 'INCOMPLETE', 'AWAITING_REVIEW'];

/** Weighted parts of a person's score. A part without enough data leaves the whole insufficient, never zero. */
function combineParts(all: { key: KpiPartKey; weight: number; result: KpiV2Evaluation }[]) {
  const counts = (p: (typeof all)[number]) =>
    p.key !== 'correctiveActions' || Boolean(p.result.components[0].counted);
  const list = all.filter(counts);
  const reasonCode: KpiReasonCode = list.every((p) => p.result.reasonCode === 'OK')
    ? 'OK'
    : REASON_ORDER.find((code) => list.some((p) => p.result.reasonCode === code)) ?? 'INCOMPLETE';
  const numbers = list.map((p) => p.result.score ?? p.result.preliminaryScore);
  const weightSum = list.reduce((sum, p) => sum + p.weight, 0);
  const total = numbers.some((n) => n == null)
    ? null
    : round1(list.reduce((sum, p, i) => sum + numbers[i]! * p.weight, 0) / weightSum);
  const weakest = (key: 'qcReviewed' | 'dutyKnown') => {
    const known = list.map((p) => p.result.evidenceCoverage[key]).filter((n): n is number => n != null);
    return known.length ? Math.min(...known) : null;
  };
  return {
    score: reasonCode === 'OK' ? total : null,
    preliminaryScore: reasonCode === 'OK' ? null : total,
    reasonCode,
    gaps: [
      ...new Set(
        list.flatMap((p) => (p.result.reasonCode === 'NO_TASKS' ? [...p.result.gaps, NOTHING[p.key] ?? 'FEW_TASKS'] : p.result.gaps))
      ),
    ],
    evidenceCoverage: {
      // A part with nothing to measure still leaves the person without that part.
      formulaWeight: round3(
        list.reduce((sum, p) => sum + (p.result.evidenceCoverage.formulaWeight ?? 0) * p.weight, 0) / weightSum
      ),
      qcReviewed: weakest('qcReviewed'),
      dutyKnown: weakest('dutyKnown'),
    },
    parts: all.map((p): KpiPart => ({ key: p.key, weight: p.weight, counted: counts(p), ...p.result })),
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

/** One violation of a branch. Listed once, whoever it also counts for. */
export type KpiV2Violation = {
  issueId: string;
  taskOccurrenceId: string | null;
  questionKey: string;
  label: string;
  severity: string;
  stationId: string | null;
  shift: ShiftName;
  /** Only where responsibility was approved in the issue. */
  employeeId: string | null;
  openedAt: string;
  deadlineAt: string;
  fixedAt: string | null;
  verified: boolean;
  state: ViolationState;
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
  /** People with KPI on: what `score` is made of. For an employee, the parts sent to the HRM, and `score` is null. `counts` and `components` are their own tasks. */
  parts: KpiPart[] | null;
  /** Shown whatever the score is, and never part of it. */
  criticalAlerts: CriticalAlert[];
  /** Branches only: every violation behind the numbers. */
  violationList?: KpiV2Violation[];
  /** Employees: the stations of their published shifts. */
  stationIds?: string[];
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
  minimums?: KpiV2Minimums;
  duty: DutySnapshot;
};

/**
 * One entry per task, with the owner stored before its window applied. When a colleague did it first,
 * it counts on the branch and station: the owner neither gains from their work nor loses by it.
 */
function resolveOccurrences(input: KpiV2Input): KpiOccurrence[] {
  const byId = new Map<string, KpiOccurrence>();
  for (const o of input.occurrences) {
    if (byId.has(o.taskOccurrenceId)) continue;
    const ownerId = input.owners?.get(o.taskOccurrenceId) ?? null;
    const own = ownerId && o.scope === 'branch' && (!o.performedByEmployeeId || o.performedByEmployeeId === ownerId);
    byId.set(
      o.taskOccurrenceId,
      own ? { ...o, ownerId, scope: 'employee', responsibleEmployeeId: ownerId } : { ...o, ownerId }
    );
  }
  return [...byId.values()];
}

const AMMAN_OFFSET_MS = 3 * 3_600_000;
/** Which half of the day an instant falls in, with the same limits as a published shift. */
const shiftAt = (at: Date): ShiftName => {
  const hour = new Date(at.getTime() + AMMAN_OFFSET_MS).getUTCHours();
  return hour >= 5 && hour < 14 ? 'morning' : 'evening';
};

/** The owner's published shift. A task nobody owns goes by the time its window opens. */
function taskShift(o: KpiOccurrence, duty: DutyIndex): ShiftName {
  const owner = o.ownerId ?? o.responsibleEmployeeId;
  const day = owner
    ? duty.employee.get(owner)?.find((d) => shiftOverlapMs(d, o.windowStartAt, o.dueAt) >= MIN_SHIFT_OVERLAP_MS)
    : undefined;
  return day ? shiftOf(day) : shiftAt(o.windowStartAt);
}

/** For the branch a task was needed whoever was away: the owner's leave never takes it out. */
const asBranchWork = (occurrences: KpiOccurrence[]) =>
  occurrences.filter((o) => o.scope !== 'leader').map((o) => (o.ownerId ? { ...o, scope: 'branch' as const } : o));

/** Per-task view of the same rules, sorted by id so it can be paged. `branch` judges it as branch work. */
export function taskEvidence(input: KpiV2Input, view: 'own' | 'branch' = 'own') {
  const duty = indexDuty(input.duty);
  const all = resolveOccurrences(input);
  return (view === 'branch' ? asBranchWork(all) : all)
    .sort((a, b) => (a.taskOccurrenceId < b.taskOccurrenceId ? -1 : 1))
    .map((o) => {
      const excludedBecause = exclusionFor(o, duty, input.asOf);
      return {
        ...o,
        stationId: o.jobGroup,
        shift: taskShift(o, duty),
        onTime: o.submittedAt ? o.submittedAt <= o.dueAt : null,
        counted: excludedBecause === null,
        excludedBecause,
      };
    });
}

export function computeKpiV2(input: KpiV2Input): KpiV2Result[] {
  const duty = indexDuty(input.duty);
  const ctx = { duty, asOf: input.asOf, periodEnded: input.asOf >= input.periodEndsAt, rules: input.rules, minimums: input.minimums ?? DEFAULT_MINIMUMS };
  const occurrences = resolveOccurrences(input);
  const issues = mergeRepeatedReports(input.issues);
  /** Everything done in the branch, once each. A manager's own administrative checks are not branch work. */
  const work = asBranchWork(occurrences);
  const group = <T>(rows: T[], key: (row: T) => string | null) => {
    const out = new Map<string, T[]>();
    for (const row of rows) {
      const k = key(row);
      if (k === null) continue;
      const list = out.get(k);
      if (list) list.push(row);
      else out.set(k, [row]);
    }
    return out;
  };
  const workByBranch = group(work, (o) => o.branchId);
  const issuesByBranch = group(issues, (i) => i.branchId);
  const tasksByPerson = group(occurrences, (o) => (o.scope === 'branch' ? null : o.responsibleEmployeeId));
  const doneByPerson = group(occurrences, (o) =>
    o.scope === 'branch' && o.submittedAt ? o.performedByEmployeeId : null
  );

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
        (workByBranch.get(p.branchId) ?? []).filter((o) => o.day >= from && o.day <= to),
        (issuesByBranch.get(p.branchId) ?? []).filter((i) => {
          const day = ammanDay(i.createdAt);
          return day >= from && day <= to;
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
  const part = (key: KpiPartKey, tasks: KpiOccurrence[], own: KpiV2Issue[], minimum: EvidenceMinimum) =>
    evaluate(tasks, own, ctx, PART_FORMULAS[key], minimum);

  const shiftsOf = (id: string) => (duty.employee.get(id) ?? []).filter((d) => d.status === 'working');
  /** By station and by the days published for them this month. Two stations or none known: the higher one. */
  const employeeMinimum = (id: string): EvidenceMinimum => {
    const shifts = shiftsOf(id);
    const days = new Set(shifts.filter((d) => d.day >= input.periodStart).map((d) => d.day)).size;
    const share = days ? days / ctx.minimums.fullDays : 1;
    const known = STATIONS.filter((s) => shifts.some((d) => d.jobGroup === s));
    const all = (known.length ? known : STATIONS).map((s) => minimumFor(ctx.minimums, s, share));
    const top = (k: keyof EvidenceMinimum) => Math.max(...all.map((m) => m[k]));
    return { tasks: top('tasks'), reviews: top('reviews'), violations: top('violations') };
  };

  const employeeParts = (id: string, own: KpiOccurrence[]) => {
    const shifts = shiftsOf(id);
    const minimum = employeeMinimum(id);
    const at = (d: DutyDay, branchId: string | null) => !d.branchId || d.branchId === branchId;
    const inBranch = [...new Set(shifts.map((d) => d.branchId))];
    const nearby = <T>(rows: Map<string, T[]>) =>
      inBranch.flatMap((b) => (b ? rows.get(b) ?? [] : [...rows.values()].flat()));
    // Their station while they were on shift there. Each check counts once in this part, whoever sent it.
    const station = part(
      'stationQuality',
      nearby(workByBranch).filter((o) =>
        shifts.some(
          (d) =>
            d.jobGroup &&
            d.jobGroup === o.jobGroup &&
            at(d, o.branchId) &&
            shiftOverlapMs(d, o.windowStartAt, o.dueAt) >= MIN_SHIFT_OVERLAP_MS
        )
      ),
      nearby(issuesByBranch).filter((i) => {
        // One proved to be somebody else's is theirs alone.
        if (i.proven && i.assigneeEmployeeId) return i.assigneeEmployeeId === id;
        return shifts.some(
          (d) =>
            i.station &&
            d.jobGroup === i.station &&
            at(d, i.branchId) &&
            d.shiftStartAt &&
            d.shiftEndAt &&
            i.createdAt >= d.shiftStartAt &&
            i.createdAt < d.shiftEndAt
        );
      }),
      minimum
    );
    if (shifts.length && !shifts.some((d) => d.jobGroup)) station.gaps.push('STATION_UNKNOWN');
    const w = KPI_V2_EMPLOYEE_WEIGHTS;
    const parts = combineParts([
      { key: 'ownTasks', weight: w.ownTasks, result: part('ownTasks', own, [], minimum) },
      { key: 'stationQuality', weight: w.stationQuality, result: station },
    ]);
    // The final score is the HRM's, so no total is made here. `reasonCode` says whether both parts are ready.
    const combined = { ...parts, score: null, preliminaryScore: null };
    if (duty.state !== 'linked' || shifts.some((d) => d.day >= input.periodStart)) return combined;
    // Nobody published a shift for them, so there is nothing to rate.
    return {
      ...combined,
      reasonCode: 'INCOMPLETE' as const,
      gaps: [...new Set<KpiGap>(['NO_PUBLISHED_SHIFT', ...combined.gaps])],
    };
  };

  /** The branch on a leader's own dates: its quality, how work was shared and done, and its violations. */
  const leaderParts = (id: string, admin: KpiOccurrence[]) => {
    const periods = input.duty.responsibilityPeriods.filter((p) => p.employeeId === id && inPeriod(p));
    const covers = (branchId: string | null, day: string) =>
      periods.some((p) => p.branchId === branchId && day >= p.from && day <= p.to);
    const branches = [...new Set(periods.map((p) => p.branchId))];
    const tasks = branches.flatMap((b) => workByBranch.get(b) ?? []).filter((o) => covers(o.branchId, o.day));
    const found = branches
      .flatMap((b) => issuesByBranch.get(b) ?? [])
      .filter((i) => covers(i.branchId, ammanDay(i.createdAt)));
    const w = KPI_V2_LEADER_WEIGHTS;
    const day = (iso: string) => Date.parse(iso) / 86_400_000;
    const last = (a: string, b: string) => (a > b ? a : b);
    const first = (a: string, b: string) => (a < b ? a : b);
    const covered = periods.reduce(
      (n, p) => n + day(first(p.to, input.periodEnd)) - day(last(p.from, input.periodStart)) + 1,
      0
    );
    const share = covered / (day(input.periodEnd) - day(input.periodStart) + 1);
    const minimum = minimumFor(ctx.minimums, 'leader', periods.length ? share : 1);
    const combined = combineParts([
      { key: 'branchQuality', weight: w.branchQuality, result: part('branchQuality', tasks, [], minimum) },
      { key: 'teamFollowUp', weight: w.teamFollowUp, result: part('teamFollowUp', [...tasks, ...admin], [], minimum) },
      { key: 'correctiveActions', weight: w.correctiveActions, result: part('correctiveActions', [], found, minimum) },
    ]);
    if (duty.state === 'linked' && !periods.length) combined.gaps.unshift('NO_RESPONSIBILITY_PERIOD');
    return combined;
  };

  const personScore = (id: string, scope: KpiScope, own: KpiOccurrence[]) => {
    const state = input.kpi.get(id) ?? 'unknown';
    if (state === 'on') return { rated: true, ...(scope === 'leader' ? leaderParts(id, own) : employeeParts(id, own)) };
    const none = { parts: null, score: null, preliminaryScore: null };
    if (state === 'off') return { ...none, rated: false, reasonCode: 'NO_TASKS' as const, gaps: [] };
    if (duty.state === 'unavailable') return { ...none, rated: true, reasonCode: 'SOURCE_UNAVAILABLE' as const };
    if (duty.state === 'not_linked') return { ...none, rated: true, reasonCode: 'HRM_NOT_LINKED' as const };
    return { ...none, rated: true, reasonCode: 'INCOMPLETE' as const, gaps: ['KPI_UNDECIDED' as const] };
  };

  const violationOf = (i: KpiV2Issue): KpiV2Violation => {
    const { state, deadline } = judgeViolation(i, input.asOf, input.rules);
    return {
      issueId: i.id,
      taskOccurrenceId: i.taskOccurrenceId,
      questionKey: i.questionKey,
      label: i.questionLabel,
      severity: i.severity,
      stationId: i.station ?? null,
      shift: shiftAt(i.createdAt),
      employeeId: i.proven ? i.assigneeEmployeeId : null,
      openedAt: i.createdAt.toISOString(),
      deadlineAt: deadline.toISOString(),
      fixedAt: i.resolvedAt?.toISOString() ?? null,
      verified: i.verified ?? false,
      state,
    };
  };
  const area = (scope: KpiScope, subjectId: string, branchId: string, tasks: KpiOccurrence[], own: KpiV2Issue[]) => ({
    ...base(scope, subjectId, branchId),
    ...evaluate(tasks, own, ctx),
    rated: true,
    parts: null,
    criticalAlerts: alerts(own),
    sharedTasksPerformed: null,
    responsibilityPeriods: scope === 'branch' ? responsibility((p) => p.branchId === branchId && inPeriod(p)) : [],
  });
  const results: KpiV2Result[] = [area('company', 'company', 'company', work, issues.filter((i) => i.branchId))];
  for (const { id } of input.branches) {
    const tasks = workByBranch.get(id) ?? [];
    const own = issuesByBranch.get(id) ?? [];
    results.push({ ...area('branch', id, id, tasks, own), violationList: own.map(violationOf) });
    const shifts = group(tasks, (o) => taskShift(o, duty));
    const shiftIssues = group(own, (i) => shiftAt(i.createdAt));
    for (const shift of ['morning', 'evening']) {
      if (!shifts.has(shift) && !shiftIssues.has(shift)) continue;
      results.push(area('shift', `${id}:${shift}`, id, shifts.get(shift) ?? [], shiftIssues.get(shift) ?? []));
    }
    const stations = group(tasks, (o) => o.jobGroup);
    const stationIssues = group(own, (i) => i.station ?? null);
    for (const station of STATIONS) {
      if (!stations.has(station) && !stationIssues.has(station)) continue;
      results.push(area('station', `${id}:${station}`, id, stations.get(station) ?? [], stationIssues.get(station) ?? []));
    }
  }
  for (const e of input.employees) {
    const scope: KpiScope = isLeaderRole(e.role) ? 'leader' : 'employee';
    const own = tasksByPerson.get(e.id) ?? [];
    const performed = doneByPerson.get(e.id) ?? [];
    results.push({
      ...base(scope, e.id, e.branchId),
      ...evaluate(own, [], ctx, PART_FORMULAS.ownTasks, scope === 'employee' ? employeeMinimum(e.id) : undefined),
      ...personScore(e.id, scope, own),
      criticalAlerts: alerts(issues.filter((i) => i.proven && i.assigneeEmployeeId === e.id)),
      ...(scope === 'employee'
        ? { stationIds: STATIONS.filter((s) => shiftsOf(e.id).some((d) => d.jobGroup === s)) }
        : {}),
      sharedTasksPerformed: {
        completed: performed.length,
        approved: performed.filter((o) => o.review === 'approved').length,
        rejected: performed.filter((o) => o.review === 'rejected').length,
      },
      responsibilityPeriods: scope === 'leader' ? responsibility((p) => p.employeeId === e.id && inPeriod(p)) : [],
    });
  }
  return results;
}

const AMMAN_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman', dateStyle: 'short' });
export function ammanDay(d: Date): string {
  return AMMAN_DAY.format(d);
}
