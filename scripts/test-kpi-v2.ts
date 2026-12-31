import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PrismaClient } from '@prisma/client';
import { emptyDuty, shiftOf, withStations, type DutyDay, type DutySnapshot } from '../src/lib/kpi-v2-duty';
import {
  classifyTaskScope,
  computeKpiV2,
  distributeEmployeeTasks,
  taskDifficulty,
  taskEvidence,
  type KpiOccurrence,
  type KpiPart,
  type KpiPartKey,
  type KpiV2Input,
  type KpiV2Issue,
} from '../src/lib/kpi-v2-engine';
import { fetchHrmDuty, stationByRef, toDutySnapshot } from '../src/lib/kpi-v2-hrm-client';
import { DEFAULT_MINIMUMS, minimumFor, minimumsSchema } from '../src/lib/kpi-v2-minimums';
import { buildHrKpiV2Feed } from '../src/lib/kpi-v2-hrm-feed';
import {
  assignTaskOwners,
  computeAndStoreKpiV2,
  isKpiV2Enabled,
  loadPhotoOccurrences,
  resolveKpiSwitch,
  parseKpiV2Period,
  isTestAccount,
  knownStations,
  saveKpiV2Results,
} from '../src/lib/kpi-v2-data';
import { assignByResponsibility, type Responsibility } from '../src/lib/kpi-v2-responsibility';

const at = (day: string, hm: string) => new Date(`${day}T${hm}:00+03:00`);
const dayOf = (n: number) => `2027-01-${String(n).padStart(2, '0')}`;
const DAYS = Array.from({ length: 31 }, (_, i) => dayOf(i + 1));

function task(day: string, extra: Partial<KpiOccurrence> = {}): KpiOccurrence {
  return {
    taskOccurrenceId: `photo:A:floor:${day}`,
    scope: 'branch',
    typeCode: 'floor_cleaning',
    jobGroup: null,
    branchId: 'A',
    day,
    windowStartAt: at(day, '08:00'),
    dueAt: at(day, '13:30'),
    responsibleEmployeeId: null,
    performedByEmployeeId: null,
    submittedAt: null,
    review: null,
    quality: null,
    ...extra,
  };
}
const done = (day: string, review: 'approved' | 'rejected' | 'pending' = 'approved', by = 'e1') => ({
  submittedAt: at(day, '10:00'),
  performedByEmployeeId: by,
  review,
  quality: review === 'pending' ? null : review === 'approved' ? 100 : 0,
});
const works = (employeeId: string, day: string, extra: Partial<DutyDay> = {}): DutyDay => ({
  employeeId,
  day,
  status: 'working',
  branchId: 'A',
  shiftStartAt: at(day, '08:00'),
  shiftEndAt: at(day, '16:00'),
  ...extra,
});
const linked = (extra: Partial<DutySnapshot> = {}): DutySnapshot => ({
  state: 'linked',
  people: [],
  employeeDays: [],
  branchDays: ['A', 'B'].flatMap((branchId) => DAYS.map((day) => ({ branchId, day, open: true }))),
  responsibilityPeriods: [],
  ...extra,
});
function run(extra: Partial<KpiV2Input>) {
  const input: KpiV2Input = {
    period: '2027-01',
    periodStart: '2027-01-01',
    periodEnd: '2027-01-31',
    periodEndsAt: at('2027-02-01', '00:00'),
    asOf: at('2027-02-01', '12:00'),
    branches: [{ id: 'A' }],
    employees: [
      { id: 'e1', role: 'staff', branchId: 'A' },
      { id: 'e2', role: 'staff', branchId: 'A' },
      { id: 'm1', role: 'manager', branchId: 'A' },
      { id: 'm2', role: 'manager', branchId: 'A' },
    ],
    kpi: new Map(['e1', 'e2', 'm1', 'm2'].map((id): [string, 'on'] => [id, 'on'])),
    occurrences: [],
    issues: [],
    rules: [],
    duty: linked(),
    ...extra,
  };
  const results = computeKpiV2(input);
  const get = (id: string) => results.find((r) => r.subjectId === id)!;
  return { input, results, get, branch: get('A') };
}
const piece = (r: { parts: KpiPart[] | null }, key: KpiPartKey) => r.parts!.find((p) => p.key === key)!;
const part = (r: { components: { key: string; score: number | null; counted: boolean }[] }, key: string) =>
  r.components.find((c) => c.key === key)!;

const STATION_LIST = ['barista', 'kitchen'].map((stationId) => ({ stationRef: `stn-a-${stationId}`, stationId, branchId: 'h-A' }));

// 1. Classification
assert.equal(classifyTaskScope({ role: null, namedEmployeeRole: null }), 'branch');
assert.equal(classifyTaskScope({ role: 'staff', namedEmployeeRole: null }), 'employee');
assert.equal(classifyTaskScope({ role: null, namedEmployeeRole: 'staff' }), 'employee');
assert.equal(classifyTaskScope({ role: 'manager', namedEmployeeRole: null }), 'leader');
assert.equal(classifyTaskScope({ role: null, namedEmployeeRole: 'assistant_manager' }), 'leader');

// 2. Shared tasks: once on the branch, performer recorded, nobody else affected
{
  const { branch, get } = run({ occurrences: DAYS.slice(0, 20).map((d, i) => task(d, i < 15 ? done(d) : {})) });
  assert.equal(branch.counts.required, 20);
  assert.equal(branch.counts.missed, 5);
  assert.equal(part(branch, 'on_time_execution').score, 75);
  assert.equal(branch.score, 84.4, '(75*50 + 100*30) / 80: no issues, so their weight is shared');
  assert.equal(branch.reasonCode, 'OK');
  assert.equal(branch.track, 'official');
  assert.deepEqual(get('e1').sharedTasksPerformed, { completed: 15, approved: 15, rejected: 0 });
  for (const id of ['e1', 'e2', 'm1']) {
    assert.equal(get(id).reasonCode, 'INCOMPLETE', 'no personal tasks is incomplete, not zero');
    assert.equal(get(id).score, null, 'a branch miss never lands on a person');
  }
}

// 3. Formula: 50 / 30 / 20
const issue = (n: number, extra: Partial<KpiV2Issue> = {}): KpiV2Issue => ({
  id: `i${n}`,
  branchId: 'A',
  assigneeEmployeeId: null,
  taskOccurrenceId: null,
  questionKey: `q${n}`,
  questionLabel: `Q${n}`,
  severity: 'medium',
  createdAt: at(dayOf(n), '10:00'),
  resolvedAt: at(dayOf(n), '15:00'),
  ...extra,
});
{
  const occurrences = DAYS.slice(0, 20).map((d, i) => task(d, i < 16 ? done(d, i < 12 ? 'approved' : 'rejected') : {}));
  const issues = [issue(1), issue(2), issue(3), issue(4, { resolvedAt: at(dayOf(9), '10:00') })];
  const { branch } = run({ occurrences, issues });
  assert.equal(part(branch, 'on_time_execution').score, 80, 'rejected photos were still sent on time');
  assert.equal(part(branch, 'approved_quality').score, 75, 'the rejection lowers quality only');
  assert.equal(part(branch, 'issue_resolution').score, 75);
  assert.equal(branch.score, 77.5);
}

// 4. Not due yet, pending QC, closed branch
{
  const occurrences = DAYS.map((d, i) => task(d, i < 12 ? done(d, i < 10 ? 'approved' : 'pending') : {}));
  const { branch } = run({ occurrences, asOf: at(dayOf(12), '20:00') });
  assert.equal(branch.counts.required, 12);
  assert.equal(branch.counts.notDueYet, 19);
  assert.equal(branch.counts.missed, 0);
  assert.equal(branch.counts.pendingQc, 2);
  assert.equal(part(branch, 'approved_quality').score, 100, 'waiting for QC is not a rejection');
  assert.equal(branch.score, null, 'a running month is preliminary');
  assert.equal(branch.preliminaryScore, 100);
  assert.equal(branch.reasonCode, 'INCOMPLETE');

  const early = run({ occurrences: [task(dayOf(20), done(dayOf(20)))], asOf: at(dayOf(20), '11:00') });
  assert.equal(early.branch.counts.required, 0, 'an early submit waits for the due time as well');

  const closed = run({
    occurrences: DAYS.map((d, i) => task(d, i < 26 ? done(d) : {})),
    duty: linked({ branchDays: DAYS.map((day, i) => ({ branchId: 'A', day, open: i < 26 })) }),
  });
  assert.equal(closed.branch.counts.excluded, 5);
  assert.equal(closed.branch.score, 100, 'holiday closure is not a miss');
}

// 5. A late QC review never lowers the score while it is waiting
{
  const occurrences = DAYS.map((d, i) => task(d, done(d, i < 30 ? 'approved' : 'pending')));
  const waiting = run({ occurrences }).branch;
  assert.deepEqual([waiting.reasonCode, waiting.score, waiting.counts.pendingQc], ['OK', 100, 1]);
  const noneReviewed = run({ occurrences: DAYS.map((d) => task(d, done(d, 'pending'))) }).branch;
  assert.equal(noneReviewed.score, 100, 'nothing reviewed: quality is left out, not zero');
  const reviewed = run({ occurrences: DAYS.map((d, i) => task(d, done(d, i < 30 ? 'approved' : 'rejected'))) }).branch;
  assert.equal(reviewed.reasonCode, 'OK');
  assert.ok(reviewed.score! < waiting.score!);
}

// 6. A real zero, no tasks, incomplete, outage and not linked are all distinguishable
{
  const missed = DAYS.map((d) => task(d));
  assert.deepEqual([run({ occurrences: missed }).branch.score, run({ occurrences: missed }).branch.reasonCode], [0, 'OK']);
  assert.equal(run({}).branch.reasonCode, 'NO_TASKS');
  assert.equal(run({ occurrences: missed.slice(0, 5) }).branch.reasonCode, 'INCOMPLETE');
  for (const [state, code] of [
    ['unavailable', 'SOURCE_UNAVAILABLE'],
    ['not_linked', 'HRM_NOT_LINKED'],
  ] as const) {
    const r = run({ occurrences: missed, duty: emptyDuty(state) }).branch;
    assert.equal(r.reasonCode, code);
    assert.equal(r.score, null);
    assert.equal(r.preliminaryScore, 0);
  }
  const unknownDays = run({ occurrences: missed, duty: linked({ branchDays: [] }) }).branch;
  assert.equal(unknownDays.reasonCode, 'INCOMPLETE');
  assert.equal(unknownDays.preliminaryScore, null, 'days the HRM has not answered for are not judged');
}

// 7. Employee tasks follow duty: leave, holiday, day off, outside the shift, night shift
{
  const mine = (day: string, extra: Partial<KpiOccurrence> = {}) =>
    task(day, { taskOccurrenceId: `own:${day}`, scope: 'employee', responsibleEmployeeId: 'e1', ...extra });
  const employeeDays = DAYS.map((d, i) =>
    i === 0
      ? works('e1', d, { status: 'leave' })
      : i === 1
        ? works('e1', d, { status: 'holiday' })
        : i === 2
          ? works('e1', d, { status: 'not_scheduled' })
          : i === 3
            ? works('e1', d, { shiftStartAt: at(d, '16:00'), shiftEndAt: at(d, '23:30') })
            : works('e1', d)
  );
  const { get, input, branch } = run({
    occurrences: DAYS.map((d, i) => mine(d, i > 3 && i < 30 ? done(d) : {})),
    duty: linked({ employeeDays }),
  });
  assert.equal(get('e1').counts.excluded, 4);
  assert.equal(get('e1').counts.required, 27);
  assert.equal(get('e1').counts.missed, 1);
  assert.equal(get('e2').counts.required, 0, 'colleagues are not affected');
  assert.equal(branch.counts.required, 27, 'a personal task counts once on the branch');
  assert.deepEqual(
    taskEvidence(input).slice(0, 5).map((t) => t.excludedBecause),
    ['ON_LEAVE', 'HOLIDAY', 'NOT_SCHEDULED', 'OUTSIDE_SHIFT', null]
  );

  const night = run({
    occurrences: [
      mine(dayOf(5), { windowStartAt: at(dayOf(5), '20:00'), dueAt: at(dayOf(6), '07:30') }),
      mine(dayOf(6), { windowStartAt: at(dayOf(6), '00:30'), dueAt: at(dayOf(6), '02:00') }),
    ],
    duty: linked({
      employeeDays: [
        works('e1', dayOf(5), { shiftStartAt: at(dayOf(5), '17:00'), shiftEndAt: at(dayOf(6), '02:00') }),
        works('e1', dayOf(6), { status: 'not_scheduled' }),
      ],
    }),
  });
  assert.equal(night.get('e1').counts.required, 2, 'a night shift covers its hours after midnight');
}

// 8. Automatic distribution: one owner each, on shift, right job, evenly spread, same answer every time
{
  const shots = [1, 2, 3, 4].map((n) =>
    task(dayOf(n), { taskOccurrenceId: `shot:${n}`, typeCode: 'espresso_shot_weight', jobGroup: 'barista' })
  );
  const duty = linked({
    employeeDays: [1, 2, 3, 4].flatMap((n) => [
      works('e1', dayOf(n), { jobGroup: 'barista' }),
      works('e2', dayOf(n), { jobGroup: 'barista', ...(n === 1 ? { status: 'leave' as const } : {}) }),
      works('cook', dayOf(n), { jobGroup: 'kitchen' }),
    ]),
  });
  const owners = distributeEmployeeTasks(shots, duty);
  assert.deepEqual([...owners.values()], ['e1', 'e2', 'e1', 'e2']);
  assert.deepEqual(distributeEmployeeTasks([...shots].reverse(), duty), owners);
  assert.equal(distributeEmployeeTasks(shots, emptyDuty('not_linked')).size, 0);
  const { get, branch } = run({ occurrences: shots, owners, duty });
  assert.equal(get('e1').counts.missed, 2);
  assert.equal(branch.counts.required, 4, 'once each on the branch');
  assert.equal(run({ occurrences: shots, duty }).branch.counts.missed, 4, 'no stored owner: stays with the branch');
}

// 9. Change of manager and transfer between branches
{
  const occurrences = DAYS.map((d, i) => task(d, i < 15 ? done(d) : {}));
  const { get, branch } = run({
    occurrences,
    duty: linked({
      responsibilityPeriods: [
        { employeeId: 'm1', branchId: 'A', from: '2026-06-01', to: dayOf(15) },
        { employeeId: 'm2', branchId: 'A', from: dayOf(16), to: '2027-12-31' },
      ],
    }),
  });
  assert.equal(get('m1').responsibilityPeriods[0].branchScore, 100);
  assert.equal(get('m1').responsibilityPeriods[0].from, '2027-01-01');
  assert.equal(get('m2').responsibilityPeriods[0].branchScore, 0, 'only the days after the handover');
  assert.equal(branch.responsibilityPeriods.length, 2);

  const own = (day: string, branchId: string) =>
    task(day, { taskOccurrenceId: `own:${branchId}:${day}`, scope: 'employee', responsibleEmployeeId: 'e1', branchId, ...done(day) });
  const moved = run({
    branches: [{ id: 'A' }, { id: 'B' }],
    occurrences: [...DAYS.slice(0, 15).map((d) => own(d, 'A')), ...DAYS.slice(15).map((d) => own(d, 'B'))],
    duty: linked({ employeeDays: DAYS.map((d, i) => works('e1', d, { branchId: i < 15 ? 'A' : 'B' })) }),
  });
  assert.equal(piece(moved.get('e1'), 'ownTasks').score, 100);
  assert.equal(moved.get('e1').counts.required, 31, 'one result across both branches');
}

// 10. Critical alerts stand apart; repeated reports are one violation
{
  const occurrences = DAYS.map((d) => task(d, done(d)));
  const critical = issue(3, { severity: 'critical' });
  const plain = run({ occurrences, issues: [issue(3)] }).branch;
  const { branch } = run({ occurrences, issues: [critical] });
  assert.equal(branch.score, 100);
  assert.equal(branch.score, plain.score);
  assert.equal(branch.criticalAlerts.length, 1);

  const open = issue(1, { resolvedAt: null, questionKey: 'fridge' });
  const again = [2, 3, 4, 5].map((n) => issue(n, { resolvedAt: null, questionKey: 'fridge' }));
  assert.equal(part(run({ occurrences, issues: [open, ...again] }).branch, 'issue_resolution').counted, false);
  const afterFix = [issue(1, { questionKey: 'fridge' }), issue(2, { questionKey: 'fridge' })];
  assert.equal(
    run({ occurrences, issues: afterFix }).branch.components.find((c) => c.key === 'issue_resolution')!.evidenceCount,
    2,
    'a new failure after a fix is a new violation'
  );
}

assert.equal(
  run({ issues: [issue(1), issue(2), issue(3)] }).branch.preliminaryScore,
  null,
  'issues alone do not make a score'
);

// 11. The same task twice counts once
assert.equal(run({ occurrences: [task(dayOf(1), done(dayOf(1))), task(dayOf(1))] }).branch.counts.required, 1);

// 12. Before 2027 is archive
assert.equal(run({ period: '2026-12', periodStart: '2026-12-01', periodEnd: '2026-12-31' }).branch.track, 'archive');

// 12b. Full-time staff: QC gives own tasks and their station on shift. The HRM makes the final score
{
  const barista = { jobGroup: 'barista' };
  const own = DAYS.slice(0, 20).map((d, i) =>
    task(d, { taskOccurrenceId: `shot:${d}`, ...barista, ...(i < 16 ? done(d) : {}) })
  );
  const shared = DAYS.map((d, i) => task(d, { ...barista, ...done(d, i < 20 ? 'approved' : 'rejected', 'e2') }));
  const kitchen = DAYS.map((d) => task(d, { taskOccurrenceId: `grill:${d}`, jobGroup: 'kitchen', ...done(d, 'rejected', 'e2') }));
  const duty = linked({
    employeeDays: DAYS.map((d, i) => works('e1', d, { ...barista, ...(i < 20 ? {} : { status: 'not_scheduled' }) })),
  });
  const owners = new Map(own.map((o) => [o.taskOccurrenceId, 'e1']));
  const input = { occurrences: [...own, ...shared, ...kitchen], owners, duty };
  const e1 = run(input).get('e1');
  assert.deepEqual(e1.parts!.map((p) => [p.key, p.weight, p.score]), [
    ['ownTasks', 30, 80],
    ['stationQuality', 30, 100],
  ]);
  assert.deepEqual([e1.score, e1.preliminaryScore, e1.reasonCode], [null, null, 'OK'], 'both parts ready, no total from QC');
  assert.equal(e1.counts.required, 20, 'counts are their own tasks');
  assert.equal(e1.sharedTasksPerformed!.completed, 0, 'e1 sent no shared photo and loses nothing for it');

  // Not on the list: work is recorded, no score
  const partTime = run({ ...input, kpi: new Map([['e1', 'on'], ['e2', 'off']]) }).get('e2');
  assert.deepEqual([partTime.rated, partTime.score, partTime.preliminaryScore], [false, null, null]);
  assert.equal(partTime.sharedTasksPerformed!.completed, 62);

  // A colleague did the named task first: it counts on the branch, not for or against the owner
  const covered = own.map((o, i) => (i < 5 ? { ...o, performedByEmployeeId: 'e2' } : o));
  const r = run({ ...input, occurrences: [...covered, ...shared] });
  assert.equal(r.get('e1').counts.required, 15);
  assert.equal(r.branch.counts.required, 51);

  // Too few tasks, no shift: no final number, and the reason is named
  const gapsOf = (extra: Partial<KpiV2Input>) => run({ ...input, ...extra }).get('e1');
  const few = gapsOf({ occurrences: [...own.slice(0, 3), ...shared] });
  assert.deepEqual([piece(few, 'ownTasks').score, few.gaps], [null, ['FEW_TASKS']], 'three perfect tasks are not a high score');
  const noShift = gapsOf({ duty: linked() });
  assert.deepEqual([noShift.score, noShift.preliminaryScore, noShift.gaps[0]], [null, null, 'NO_PUBLISHED_SHIFT']);
  assert.ok(gapsOf({ duty: linked({ employeeDays: DAYS.map((d) => works('e1', d)) }) }).gaps.includes('STATION_UNKNOWN'));
  const waiting = gapsOf({ occurrences: [...own, ...shared].map((o) => (o.submittedAt ? { ...o, review: 'pending' as const, quality: null } : o)) });
  assert.deepEqual([waiting.reasonCode, waiting.gaps], ['AWAITING_REVIEW', ['AWAITING_REVIEW']]);

  // Violations: only of their station and shift, or proved to be theirs
  const stationIssues = (extra: Partial<KpiV2Issue>) =>
    part(piece(run({ ...input, issues: [1, 2, 3].map((n) => issue(n, { resolvedAt: null, station: 'barista', ...extra })) }).get('e1'), 'stationQuality'), 'issue_resolution');
  assert.equal(stationIssues({}).score, 0);
  assert.equal(stationIssues({ station: 'kitchen' }).score, null, 'another station');
  assert.equal(stationIssues({ station: null }).score, null, 'station unknown: stays on the branch');
  assert.equal(stationIssues({ branchId: 'B' }).score, null, 'another branch');
  assert.equal(stationIssues({ assigneeEmployeeId: 'e2', proven: true }).score, null, 'proved to be a colleague');
  assert.equal(stationIssues({ assigneeEmployeeId: 'e1', proven: true, station: null }).score, 0);
  const evening = [1, 2, 3].map((n) => issue(n, { resolvedAt: null, station: 'barista', createdAt: at(dayOf(n), '20:00') }));
  assert.equal(piece(run({ ...input, issues: evening }).get('e1'), 'stationQuality').score, 100, 'an evening violation never reaches the morning shift');
  const levels = run({ ...input, issues: evening });
  const area = (id: string) => levels.results.find((x) => x.subjectId === id)!;
  assert.equal(part(area('A:morning'), 'issue_resolution').score, null);
  assert.equal(part(area('A:evening'), 'issue_resolution').score, 0);
  assert.equal(part(area('A:barista'), 'issue_resolution').score, 0);
  assert.equal(part(area('company'), 'issue_resolution').score, 0);
  assert.equal(area('company').counts.required, levels.branch.counts.required);
  assert.equal(area('A:barista').counts.required + area('A:kitchen').counts.required, levels.branch.counts.required);

  // The owner on leave: not theirs, and still needed by the branch
  const away = run({ ...input, occurrences: own, duty: linked({ employeeDays: DAYS.map((d) => works('e1', d, { status: 'leave' })) }) });
  assert.deepEqual([away.get('e1').counts.excluded, away.branch.counts.required], [20, 20]);

  // Named tasks go to full-time staff only
  const shots = own.map((o) => ({ ...o, typeCode: 'espresso_shot_weight' }));
  const both = linked({ employeeDays: DAYS.flatMap((d) => [works('e1', d), works('e2', d)]) });
  assert.deepEqual(new Set(distributeEmployeeTasks(shots, both, { kpi: new Map([['e2', 'on']]) }).values()), new Set(['e2']));

  // The switch: the owner's choice, then the HRM, else unknown. Unknown is not a zero and gets no tasks.
  const staff = ['full', 'part', 'temp', 'gone', 'chosenOn', 'chosenOff'].map((id) => ({ id, role: 'staff' }));
  const person = (employeeId: string, employmentType: 'full_time' | 'part_time' | null, active = true) => ({ employeeId, employmentType, active });
  const state = resolveKpiSwitch(
    [...staff, { id: 'boss', role: 'manager' }],
    [{ employeeId: 'chosenOn', enabled: true }, { employeeId: 'chosenOff', enabled: false }],
    [
      person('full', 'full_time'),
      person('part', 'part_time'),
      person('temp', null),
      person('gone', 'full_time', false),
      person('chosenOn', 'part_time'),
      person('chosenOff', 'full_time'),
    ]
  );
  assert.deepEqual(Object.fromEntries(state), {
    full: 'on', part: 'off', temp: 'unknown', gone: 'off', chosenOn: 'on', chosenOff: 'off', boss: 'on',
  });
  const unknown = run({ ...input, kpi: new Map() }).get('e1');
  assert.deepEqual([unknown.score, unknown.preliminaryScore, unknown.reasonCode, unknown.rated], [null, null, 'INCOMPLETE', true]);
}

// 12c. Sharing out: station, difficulty and hours on shift
{
  const jobs = DAYS.slice(0, 24).flatMap((d) =>
    ['coffee_machine_calibration', 'espresso_shot_weight', 'portafilter_coffee_dose'].map((typeCode) =>
      task(d, { taskOccurrenceId: `${typeCode}:${d}`, typeCode, jobGroup: 'barista' })
    )
  );
  const loadOf = (owners: Map<string, string>, id: string) =>
    jobs.filter((o) => owners.get(o.taskOccurrenceId) === id).reduce((n, o) => n + taskDifficulty(o.typeCode), 0);
  const even = distributeEmployeeTasks(jobs, linked({ employeeDays: DAYS.flatMap((d) => [works('e1', d), works('e2', d)]) }));
  assert.equal(loadOf(even, 'e1'), loadOf(even, 'e2'), 'same hours, same difficulty');
  const half = distributeEmployeeTasks(
    jobs,
    linked({ employeeDays: DAYS.flatMap((d) => [works('e1', d), works('e2', d, { shiftEndAt: at(d, '12:00') })]) })
  );
  assert.ok(Math.abs(loadOf(half, 'e1') / loadOf(half, 'e2') - 2) < 0.1, 'half the hours, half the load');
  const cook = distributeEmployeeTasks(jobs, linked({ employeeDays: DAYS.map((d) => works('e1', d, { jobGroup: 'kitchen' })) }));
  assert.equal(cook.size, 0, 'no barista on shift: the task stays with the branch');

  // Stations: chosen by hand, else the only one on the responsibilities page, else the HRM's
  const rule = (station: string, primaryEmployeeId: string, substituteEmployeeId: string | null = null, shift = 'all'): Responsibility => ({
    branchId: 'A', station, shift, primaryEmployeeId, substituteEmployeeId,
  });
  assert.deepEqual(
    Object.fromEntries(
      knownStations([{ employeeId: 'e2', station: 'kitchen' }], [rule('barista', 'e1'), rule('barista', 'e2'), rule('barista', 'x'), rule('kitchen', 'x')])
    ),
    { e1: 'barista', e2: 'kitchen' }
  );
  const placed = withStations(linked({ employeeDays: [works('e1', dayOf(1), { jobGroup: 'kitchen' }), works('e2', dayOf(1), { jobGroup: 'kitchen' })] }), new Map([['e1', 'barista']]));
  assert.deepEqual(placed.employeeDays.map((d) => d.jobGroup), ['barista', 'kitchen']);
  const startsAt = (hm: string) => shiftOf(works('e1', dayOf(1), { shiftStartAt: at(dayOf(1), hm) }));
  assert.deepEqual(['05:00', '13:59', '14:00', '01:00'].map(startsAt), ['morning', 'morning', 'evening', 'evening']);
  assert.deepEqual(
    [{ name: 'test' }, { name: 'Test 2' }, { name: 'Testa' }, { name: 'Sami', email: 'test1@x.y' }, { name: 'Sami', email: 'testa@x.y' }].map((e) => isTestAccount(e)),
    [true, true, false, true, false]
  );
  assert.equal(isTestAccount({ name: 'test' }, false), false, 'the choice here wins');

  // Responsibility: the primary on duty, else the substitute, else the branch
  const bar = { typeCode: 'floor_cleaning', jobGroup: 'barista' };
  const give = (days: DutyDay[], rules: Responsibility[], o = task(dayOf(5), bar), who = ['e1', 'e2']) => {
    const a = assignByResponsibility([o], linked({ employeeDays: days }), rules, new Map([[o.taskOccurrenceId, new Set(who)]])).get(o.taskOccurrenceId);
    return a ? [a.employeeId, a.transfer?.reason ?? null] : null;
  };
  const rules = [rule('barista', 'e1', 'e2')];
  const e2Works = works('e2', dayOf(5));
  assert.deepEqual(give([works('e1', dayOf(5)), e2Works], rules), ['e1', null]);
  assert.deepEqual(give([works('e1', dayOf(5), { status: 'leave' }), e2Works], rules), ['e2', 'ON_LEAVE']);
  assert.deepEqual(give([works('e1', dayOf(5), { status: 'holiday' }), e2Works], rules), ['e2', 'HOLIDAY']);
  assert.deepEqual(give([e2Works], rules), ['e2', 'NOT_SCHEDULED']);
  assert.deepEqual(give([works('e1', dayOf(5), { shiftStartAt: at(dayOf(5), '15:00'), shiftEndAt: at(dayOf(5), '23:00') }), e2Works], rules), ['e2', 'OUTSIDE_SHIFT']);
  assert.deepEqual(give([works('e1', dayOf(5)), e2Works], rules, undefined, ['e2']), ['e2', 'PHOTO_OFF']);
  assert.equal(give([works('e1', dayOf(5), { status: 'leave' })], rules), null, 'nobody on duty: the branch');
  assert.equal(give([works('e1', dayOf(5), { branchId: 'B' })], rules), null, 'on duty in another branch');
  const split = [rule('barista', 'e1', null, 'morning'), rule('barista', 'e2', null, 'evening')];
  const night = works('e2', dayOf(5), { shiftStartAt: at(dayOf(5), '16:00'), shiftEndAt: at(dayOf(6), '02:00') });
  const midnight = task(dayOf(6), { ...bar, windowStartAt: at(dayOf(6), '00:00'), dueAt: at(dayOf(6), '02:00') });
  assert.deepEqual(give([works('e1', dayOf(5)), night], split), ['e1', null]);
  assert.deepEqual(give([works('e1', dayOf(5)), night], split, midnight), ['e2', null], 'after midnight is still the evening shift');
  assert.deepEqual(
    [
      stationByRef(STATION_LIST, 'stn-a-kitchen', 'h-A'),
      stationByRef(STATION_LIST, 'stn-a-kitchen', 'h-B'),
      stationByRef(STATION_LIST, null, 'h-A'),
      stationByRef(STATION_LIST, 'barista', 'h-A'),
    ],
    ['kitchen', undefined, undefined, undefined],
    'by its reference in its own branch, never by a name'
  );
}

// 12d. Leaders: 50% branch quality, 30% sharing out and follow-up, 20% violations, on their own dates only
{
  const shared = DAYS.map((d, i) => task(d, i < 20 ? done(d) : {}));
  const team = DAYS.slice(0, 20).map((d, i) =>
    task(d, { taskOccurrenceId: `shot:${d}`, typeCode: 'espresso_shot_weight', ...(i < 10 ? done(d) : {}) })
  );
  const duty = linked({
    employeeDays: DAYS.flatMap((d) => [works('e1', d), works('m1', d)]),
    responsibilityPeriods: [{ employeeId: 'm1', branchId: 'A', from: dayOf(1), to: dayOf(20) }],
  });
  const base = { occurrences: [...shared, ...team], owners: new Map(team.map((o) => [o.taskOccurrenceId, 'e1'])), duty };
  const m1 = run(base).get('m1');
  assert.deepEqual(m1.parts!.map((p) => [p.key, p.weight, p.score, p.counted]), [
    ['branchQuality', 50, 100, true],
    ['teamFollowUp', 30, 62.5, true],
    ['correctiveActions', 20, null, false],
  ]);
  assert.deepEqual([m1.score, m1.preliminaryScore, m1.reasonCode], [null, null, 'OK'], 'the HRM makes the total; no violations is not a shortfall');
  const byManager = run({ ...base, occurrences: [...shared.map((o) => (o.submittedAt ? { ...o, performedByEmployeeId: 'm1' } : o)), ...team] });
  assert.deepEqual(byManager.get('m1').parts, m1.parts, 'photos the manager sends change nothing');
  const late = [1, 2, 3].map((n) => issue(n, { resolvedAt: null }));
  assert.deepEqual(run({ ...base, issues: late }).get('m1').parts!.map((p) => p.score), [100, 62.5, 0], 'open violations lower their own part only');
  const nobody = run({ ...base, duty: linked() }).get('m1');
  assert.deepEqual([nobody.score, nobody.gaps[0]], [null, 'NO_RESPONSIBILITY_PERIOD']);
}

// 12e. Violations against their time limit, not applicable apart from missing, minimums by role and days
{
  const occurrences = DAYS.map((d) => task(d, done(d)));
  const rules = [{ severity: 'medium', slaHours: 48, active: true }];
  const fixed = [1, 2, 3].map((n) => issue(n));
  const open = issue(20, { resolvedAt: null });
  const midMonth = (asOf: Date) => run({ occurrences, issues: [...fixed, open], rules, asOf }).branch;
  const within = midMonth(at(dayOf(21), '10:00'));
  assert.deepEqual([part(within, 'issue_resolution').score, within.violations.within_deadline], [100, 1], 'still inside its time limit: not a failure');
  const over = midMonth(at(dayOf(23), '10:00'));
  assert.deepEqual([part(over, 'issue_resolution').score, over.violations.overdue], [75, 1]);
  assert.deepEqual(over.violationList!.map((v) => v.state), ['fixed_in_time', 'fixed_in_time', 'fixed_in_time', 'overdue']);
  assert.equal(over.violationList![3].deadlineAt, at(dayOf(22), '10:00').toISOString());

  const state = (r: ReturnType<typeof run>['branch'], key: string) => r.components.find((c) => c.key === key)!.state;
  const clean = run({ occurrences }).branch;
  assert.deepEqual([state(clean, 'issue_resolution'), clean.evidenceCoverage.formulaWeight], ['not_applicable', 1]);
  assert.equal(state(run({ occurrences, issues: [issue(1)] }).branch, 'issue_resolution'), 'too_few');
  assert.equal(state(run({ occurrences: DAYS.map((d) => task(d, done(d, 'pending'))) }).branch, 'approved_quality'), 'awaiting');
  const noDuty = run({ occurrences, duty: linked({ branchDays: [] }) }).branch;
  assert.deepEqual([state(noDuty, 'on_time_execution'), noDuty.counts.dutyUnknown, noDuty.counts.notApplicable], ['missing', 31, 0]);
  const shut = run({ occurrences, duty: linked({ branchDays: DAYS.map((day) => ({ branchId: 'A', day, open: false })) }) }).branch;
  assert.deepEqual([shut.reasonCode, shut.gaps, shut.counts.notApplicable, shut.counts.dutyUnknown], ['NO_TASKS', [], 31, 0]);

  // On time and evidence quality never touch each other
  const late = DAYS.map((d) => task(d, { ...done(d), submittedAt: at(d, '14:00') }));
  const lateRow = run({ occurrences: late }).branch;
  assert.deepEqual([part(lateRow, 'on_time_execution').score, part(lateRow, 'approved_quality').score, lateRow.evidenceQuality], [0, 100, 100]);

  // 11 of 22 days: half the minimum, but never under the floor
  assert.deepEqual(minimumFor(DEFAULT_MINIMUMS, 'barista', 11 / 22), { tasks: 5, reviews: 5, violations: 3 });
  assert.deepEqual([minimumFor(DEFAULT_MINIMUMS, 'barista', 0.05).tasks, minimumFor(DEFAULT_MINIMUMS, 'barista', 2).tasks], [5, 10]);
  assert.equal(minimumsSchema.safeParse({ ...DEFAULT_MINIMUMS, floor: 0 }).success, false);
  const own = DAYS.slice(0, 8).map((d) => task(d, { taskOccurrenceId: `own:${d}`, scope: 'employee', responsibleEmployeeId: 'e1', jobGroup: 'barista', ...done(d) }));
  const worked = (n: number, station: string, minimums = DEFAULT_MINIMUMS) =>
    piece(run({ occurrences: own, minimums, duty: linked({ employeeDays: DAYS.slice(0, n).map((d) => works('e1', d, { jobGroup: station })) }) }).get('e1'), 'ownTasks');
  assert.deepEqual([worked(12, 'barista').score, worked(31, 'barista').score], [100, null], '8 tasks are enough for 12 days, not for a full month');
  const lower = { ...DEFAULT_MINIMUMS, groups: { ...DEFAULT_MINIMUMS.groups, kitchen: { tasks: 8, reviews: 8, violations: 3 } } };
  assert.deepEqual([worked(31, 'kitchen', lower).score, worked(31, 'barista', lower).score], [100, null], 'the role decides');
}

async function dataTests() {
  // Stored rows: 8 possible submitters plus a duplicate submit are still one task each
  const row = { scheduleId: 's1', branchId: 'A', periodKey: dayOf(1), windowStartAt: at(dayOf(1), '08:00'), dueAt: at(dayOf(1), '13:30') };
  const submission = (employeeId: string, hm: string) => ({ employeeId, submittedAt: at(dayOf(1), hm), status: 'approved' });
  const fake = {
    photoCheckSchedule: {
      findMany: async () => [
        { id: 's1', role: null, employeeId: null, employee: null, type: { code: 'floor_cleaning', groupKey: 'barista' } },
        { id: 's2', role: null, employeeId: null, employee: null, type: { code: 'table_cleaning', groupKey: 'barista' } },
      ],
    },
    photoCheckTask: {
      groupBy: async () => [row, { ...row, scheduleId: 's2' }],
      findMany: async () => [
        { id: 't2', ...row, submission: submission('late', '11:00') },
        { id: 't1', ...row, submission: submission('first', '10:00') },
      ],
    },
  } as unknown as PrismaClient;
  const loaded = await loadPhotoOccurrences(fake, { from: dayOf(1), to: dayOf(31) });
  assert.equal(loaded.length, 2);
  assert.equal(loaded.find((o) => o.submittedAt)?.performedByEmployeeId, 'first');

  // Revisions: same content keeps the number, change adds one, an ended period keeps its history
  type Row = { id: string; resultId: string; revision: number; contentHash: string; periodEnded: boolean };
  let rows: Row[] = [];
  const store = {
    kpiV2Result: {
      findMany: async () => [...rows].sort((a, b) => a.revision - b.revision),
      updateMany: async () => {},
      createMany: async ({ data }: { data: Row[] }) => data.forEach((d) => rows.push({ ...d, id: `r${d.revision}` })),
      deleteMany: async ({ where }: { where: { id: { in: string[] } } }) => {
        rows = rows.filter((r) => !where.id.in.includes(r.id));
      },
    },
  } as unknown as PrismaClient;
  const occurrences = DAYS.map((d) => task(d, done(d)));
  const running = run({ occurrences, asOf: at(dayOf(12), '20:00') }).branch;
  const ended = run({ occurrences }).branch;
  const save = (r: typeof ended) => saveKpiV2Results(store, [r], '2027-01', new Date());
  assert.deepEqual([await save(running), await save(running)], [1, 0]);
  await save(ended);
  assert.deepEqual(rows.map((r) => r.revision), [2]);
  await save({ ...ended, formulaVersion: 'next' });
  assert.deepEqual(rows.map((r) => r.revision), [2, 3], 'a formula change after the period ended is traceable');
}

// 13. HRM duty API: made-up answer in the agreed shape
const hrmDay = (date: string, status: string, shift: [string, string] | null = null, branchId: string | null = 'h-A') => ({
  date,
  branchId,
  status,
  shiftStart: shift?.[0] ?? null,
  shiftEnd: shift?.[1] ?? null,
  overnight: shift ? shift[1] <= shift[0] : false,
});
const hrmBody = (extra: object = {}) => ({
  apiVersion: 2,
  stations: STATION_LIST,
  employees: [
    {
      employeeId: 'h-e1',
      code: null,
      days: [
        hrmDay(dayOf(1), 'approved_leave'),
        hrmDay(dayOf(2), 'holiday'),
        hrmDay(dayOf(3), 'weekly_off'),
        hrmDay(dayOf(4), 'not_scheduled'),
        hrmDay(dayOf(5), 'not_employed', null, null),
        hrmDay(dayOf(6), 'on_duty', ['17:00', '02:00']),
        hrmDay(dayOf(7), 'something_new'),
        hrmDay(dayOf(8), 'on_duty', ['08:00', '16:00']),
      ],
    },
    { employeeId: 'h-unlinked', code: null, days: [hrmDay(dayOf(1), 'on_duty', ['08:00', '16:00'])] },
  ],
  branches: [
    {
      branchId: 'h-A',
      code: null,
      days: [
        { date: dayOf(1), open: true, reason: 'staff_on_duty' },
        { date: dayOf(2), open: false, reason: 'holiday' },
        { date: dayOf(3), open: null, reason: 'no_published_shift' },
      ],
    },
  ],
  responsibilities: [
    { branchId: 'h-A', employeeId: 'h-m1', from: null, to: dayOf(15), recorded: false },
    { branchId: 'h-A', employeeId: 'h-m2', from: dayOf(16), to: null, recorded: true },
  ],
  ...extra,
});
const ids = { employees: { 'h-e1': 'e1', 'h-m1': 'm1', 'h-m2': 'm2' }, branches: { 'h-A': 'A' } };
{
  const stopped = hrmBody();
  Object.assign(stopped.employees[0], { active: false, employmentType: 'temporary', jobTitleKey: 'baristaAssociate' });
  const s = toDutySnapshot(stopped, ids);
  assert.ok(s.employeeDays.every((d) => d.status !== 'working'), 'nobody stopped in the HRM is on shift');
  assert.deepEqual(s.people, [{ employeeId: 'e1', employmentType: null, active: false }]);

  const roster = hrmBody();
  Object.assign(roster.employees[0], { stationRef: 'stn-a-barista' });
  const stationOn = (stationRef?: string | null) => {
    const body = structuredClone(roster);
    if (stationRef !== undefined) for (const d of body.employees[0].days) Object.assign(d, { stationRef });
    return toDutySnapshot(body, ids).employeeDays.find((d) => d.status === 'working')!.jobGroup;
  };
  assert.deepEqual([stationOn(), stationOn('stn-a-kitchen'), stationOn(null)], ['barista', 'kitchen', undefined], "the day's own station wins, none included");

  const duty = toDutySnapshot(hrmBody(), ids);
  assert.deepEqual(
    duty.employeeDays.map((d) => [d.employeeId, d.day, d.status]),
    [
      ['e1', dayOf(1), 'leave'],
      ['e1', dayOf(2), 'holiday'],
      ['e1', dayOf(3), 'not_scheduled'],
      ['e1', dayOf(4), 'not_scheduled'],
      ['e1', dayOf(5), 'not_scheduled'],
      ['e1', dayOf(6), 'working'],
      ['e1', dayOf(8), 'working'],
    ],
    'an unknown status or unlinked person stays unknown'
  );
  const night = duty.employeeDays[5];
  assert.deepEqual([night.shiftStartAt, night.shiftEndAt], [at(dayOf(6), '17:00'), at(dayOf(7), '02:00')]);
  assert.deepEqual(duty.branchDays.map((d) => d.open), [true, false], 'open: null is unknown');

  const r = run({ occurrences: [1, 2, 3].map((n) => task(dayOf(n))), duty });
  assert.equal(r.branch.counts.missed, 1);
  assert.deepEqual(taskEvidence(r.input).map((t) => t.excludedBecause), [null, 'BRANCH_CLOSED', 'DUTY_UNKNOWN']);
  assert.equal(r.branch.reasonCode, 'INCOMPLETE');

  const full = run({
    occurrences: DAYS.map((d, i) => task(d, i < 15 ? done(d) : {})),
    duty: { ...linked(), responsibilityPeriods: duty.responsibilityPeriods },
  });
  const [m1, m2] = full.branch.responsibilityPeriods;
  assert.deepEqual([m1.from, m1.to, m1.startUnknown, m1.branchScore], [dayOf(1), dayOf(15), true, 100]);
  assert.deepEqual([m2.from, m2.to, m2.startUnknown, m2.branchScore], [dayOf(16), dayOf(31), undefined, 0]);

  // 14. The feed the HRM reads
  const stamp = { revision: 2, generatedAt: '2027-02-01T09:00:00.000Z', dataThrough: '2027-02-01T09:00:00.000Z' };
  const feedFor = (employees: string[], branches: string[]) => buildHrKpiV2Feed({
    linked: { employees: new Set(employees), branches: new Set(branches) },
    period: '2027-01',
    periodStart: dayOf(1),
    periodEnd: dayOf(31),
    generatedAt: at('2027-02-01', '12:00'),
    results: full.results.map((x) => ({ ...x, ...stamp })),
    branches: [{ id: 'A', name: 'Branch A' }],
    employees: [{ id: 'e1', name: 'Person 1', role: 'staff', status: 'active' }],
    stationRef: (branchId, stationId) => (stationId ? `${branchId}/${stationId}` : null),
  });
  const feed = feedFor(['e1', 'm1', 'm2'], ['A']);
  const some = feedFor(['m1'], ['A']);
  assert.deepEqual([some.employees.map((e) => e.employeeId), some.branches[0].leaders.map((l) => l.employeeId), some.branches[0].periods.length], [['m1'], ['m1'], 1], 'nobody without a saved link leaves');
  assert.doesNotMatch(JSON.stringify(some), /"(e1|e2|m2)"/);
  const none = feedFor([], []);
  assert.deepEqual([none.employees, none.branches, none.revision, none.dataThrough], [[], [], 0, null], 'no links, no data');
  assert.deepEqual([feed.apiVersion, feed.revision, feed.periodStart, feed.periodEnd], [2, 10, dayOf(1), dayOf(31)]);
  const e1 = feed.employees.find((e) => e.employeeId === 'e1')!;
  assert.deepEqual([e1.score, e1.scoreStatus, e1.reasonCode], [null, 'parts_only', 'INCOMPLETE']);
  assert.deepEqual([e1.finalScoreBy, e1.qcPartsStatus, e1.hrmWeight, e1.weights], ['HRM', 'not_rated', 40, { personal: 30, station: 30 }]);
  const boss = feed.employees.find((e) => e.employeeId === 'm1')!;
  assert.deepEqual([boss.finalScoreBy, boss.score, boss.hrmWeight, boss.scoreStatus, boss.weights], ['HRM', null, 0, 'parts_only', { branchQuality: 62.5, teamFollowUp: 37.5, correctiveActions: 0 }]);
  assert.ok(!('comparison' in e1), 'no score of the old formula in this feed');
  assert.equal(feed.dutyBasis, 'published_shift');
  assert.equal(e1.quality.branch!.score, full.branch.score);
  const branchRow = feed.branches[0];
  assert.deepEqual(
    Object.fromEntries(['required', 'done', 'reviewed', 'awaitingReview', 'late'].map((k) => [k, branchRow.quality[k as 'late']])),
    { required: 31, done: 15, reviewed: 15, awaitingReview: 0, late: 0 }
  );
  assert.equal(branchRow.quality.evidenceCoverage, 100, 'no violations is not missing data');
  assert.deepEqual(branchRow.leaders.map((l) => l.employeeId), ['m1', 'm2']);
  assert.deepEqual(branchRow.periods.map((p) => p.quality.score), [100, 0]);
  assert.doesNotMatch(JSON.stringify(feed), /salary|contact|phone|note/i);
}

async function hrmTests() {
  const url = 'https://hrm.test';
  const key = 'k'.repeat(32);
  const days = { from: dayOf(1), to: dayOf(31) };
  const calls: { url: string; init: RequestInit }[] = [];
  const answer = (status: number, body: unknown) =>
    (async (u: string, init: RequestInit) => {
      calls.push({ url: u, init });
      return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
  assert.equal(await fetchHrmDuty(days, { url: '', key }), 'not_linked');
  assert.equal(await fetchHrmDuty(days, { url, key: 'short' }), 'not_linked');

  const quiet = console.error;
  console.error = () => {};
  try {
    for (const [status, code] of [
      [503, 'qc_feed_off'],
      [401, 'api_key_invalid'],
      [429, 'rate_limited'],
      [400, 'bad_range'],
      [302, ''],
    ] as const) {
      assert.equal(await fetchHrmDuty(days, { url, key, fetcher: answer(status, { code }) }), 'unavailable');
    }
    assert.equal(await fetchHrmDuty(days, { url, key, fetcher: answer(200, { apiVersion: 9 }) }), 'unavailable');
    assert.equal(await fetchHrmDuty(days, { url, key, fetcher: answer(200, hrmBody({ apiVersion: 1 })) }), 'unavailable', 'the old contract');
    const down = (async () => Promise.reject(new Error('timeout'))) as unknown as typeof fetch;
    assert.equal(await fetchHrmDuty(days, { url, key, fetcher: down }), 'unavailable');
    const before = calls.length;
    assert.equal(await fetchHrmDuty(days, { url: 'http://hrm.test', key, fetcher: answer(200, hrmBody()) }), 'unavailable');
    assert.equal(calls.length, before, 'the key never goes out without https');
  } finally {
    console.error = quiet;
  }

  calls.length = 0;
  const ok = { url, key, fetcher: answer(200, hrmBody()), now: 1_000 };
  assert.equal(typeof (await fetchHrmDuty(days, ok)), 'object');
  assert.equal(calls[0].url, `${url}/api/integrations/qc/duty?from=2027-01-01&to=2027-01-31`);
  assert.deepEqual(calls[0].init.headers, { 'X-API-Key': key });
  assert.equal(calls[0].init.redirect, 'manual');
  await fetchHrmDuty(days, { ...ok, now: 60_000 });
  assert.equal(calls.length, 1, 'read again within five minutes comes from memory');
  await fetchHrmDuty(days, { ...ok, now: 400_000 });
  assert.equal(calls.length, 2);
  const second = await fetchHrmDuty(days, { ...ok, url: 'https://hrm2.test', fetcher: answer(200, hrmBody({ apiVersion: 2 })) });
  assert.equal(typeof second, 'object', 'version 2 only adds fields');

  // 15. Owners: stored before the window, fixed after it opens, changed only if the shift changes
  const shot = (n: number) =>
    task(dayOf(n), { taskOccurrenceId: `photo:A:s:${dayOf(n)}`, typeCode: 'espresso_shot_weight' });
  const stored = new Map<string, string>([[`photo:A:s:${dayOf(5)}`, 'gone']]);
  type Moved = { taskOccurrenceId: string; fromEmployeeId: string; toEmployeeId: string | null; reason: string };
  const moves: Moved[] = [];
  let responsible: Responsibility[] = [];
  const db = {
    photoCheckTask: {
      findMany: async () =>
        [6, 7].flatMap((n) =>
          ['e1', 'e2'].map((assigneeEmployeeId) => ({ scheduleId: 's', branchId: 'A', periodKey: dayOf(n), assigneeEmployeeId }))
        ),
    },
    kpiV2Responsibility: { findMany: async () => responsible },
    $executeRaw: async (_sql: unknown, _asOf: Date, rows: string) =>
      (JSON.parse(rows) as [string, string, string][]).forEach(([task, , who]) => stored.set(task, who)),
    kpiV2TaskTransfer: { createMany: async ({ data }: { data: Moved[] }) => moves.push(...data) },
    kpiV2TaskOwner: {
      deleteMany: async ({ where }: { where: { taskOccurrenceId: { in: string[] } } }) =>
        where.taskOccurrenceId.in.forEach((id) => stored.delete(id)),
    },
  } as unknown as PrismaClient;
  const asOf = at(dayOf(5), '09:00');
  const assign = (duty: DutySnapshot) =>
    assignTaskOwners(db, run({ asOf, occurrences: [5, 6, 7].map(shot), owners: new Map(stored), duty }).input);
  const both = [6, 7].flatMap((n) => ['cook', 'e1', 'e2'].map((e) => works(e, dayOf(n))));
  assert.equal(await assign(emptyDuty('unavailable')), 0);
  assert.equal(await assign(linked({ employeeDays: both })), 2);
  assert.deepEqual([...stored.values()], ['gone', 'e1', 'e2'], 'only people the app sent the task to; an open window is fixed');
  assert.equal(await assign(linked({ employeeDays: both })), 0, 'the same shifts change nothing');
  const onLeave = both.map((d) => (d.employeeId === 'e1' ? { ...d, status: 'leave' as const } : d));
  assert.equal(await assign(linked({ employeeDays: onLeave })), 1);
  assert.equal(stored.get(`photo:A:s:${dayOf(6)}`), 'e2', 'leave approved before the window moves the task');
  assert.equal(await assign(linked()), 2);
  assert.equal(stored.size, 1, 'nobody on shift: back to the branch');
  assert.deepEqual(moves.map((m) => [m.fromEmployeeId, m.toEmployeeId, m.reason]), [
    ['e1', 'e2', 'REASSIGNED'],
    ['e2', null, 'REASSIGNED'],
    ['e2', null, 'REASSIGNED'],
  ]);
  moves.length = 0;
  responsible = [{ branchId: 'A', station: 'barista', shift: 'all', primaryEmployeeId: 'e1', substituteEmployeeId: 'e2' }];
  const byRole = (duty: DutySnapshot) =>
    assignTaskOwners(db, run({ asOf, occurrences: [6, 7].map((n) => ({ ...shot(n), typeCode: 'floor_cleaning', jobGroup: 'barista' })), owners: new Map(stored), duty }).input);
  assert.equal(await byRole(linked({ employeeDays: onLeave })), 2);
  assert.deepEqual(moves.map((m) => [m.fromEmployeeId, m.toEmployeeId, m.reason]), [['e1', 'e2', 'ON_LEAVE'], ['e1', 'e2', 'ON_LEAVE']]);
  assert.equal(await byRole(linked({ employeeDays: both })), 2, 'back from leave before the window: theirs again');
}

// 16. An HRM outage keeps the stored result
async function outageTest() {
  const none = { findMany: async () => [] };
  const saved: unknown[] = [];
  const db = {
    branch: { findMany: async () => [{ id: 'A' }, { id: 'B' }] },
    employee: none,
    escalationRule: none,
    issue: none,
    inspectionTask: none,
    photoCheckSchedule: none,
    photoCheckTask: { ...none, groupBy: async () => [] },
    kpiV2TaskOwner: none,
    kpiV2EmployeeSetting: none,
    kpiV2EmployeeAssignment: none,
    kpiV2Responsibility: none,
    kpiV2QuestionStation: none,
    kpiV2IssueStation: none,
    qcAppConfig: { findUnique: async () => null },
    kpiV2Result: {
      findMany: async ({ select }: { select: object }) =>
        'contentHash' in select ? [] : [{ resultId: 'branch:A:2027-01' }, { resultId: 'company:company:2027-01' }],
      createMany: async ({ data }: { data: { resultId: string }[] }) => saved.push(...data.map((d) => d.resultId)),
    },
  } as unknown as PrismaClient;
  await computeAndStoreKpiV2(db, '2027-01', { duty: emptyDuty('unavailable') });
  assert.deepEqual(await computeAndStoreKpiV2(db, '2026-12', { duty: linked() }), { results: 0, changed: 0 }, 'nothing before 2027');
  assert.deepEqual(saved, ['branch:B:2027-01'], 'only a subject with no result yet is marked unavailable');
}

assert.equal(parseKpiV2Period('2027-01'), '2027-01');
for (const bad of [null, '', '2027-13', '2027-W01', '2027-01-01']) assert.equal(parseKpiV2Period(bad), null);
delete process.env.KPI_V2_ENABLED;
assert.equal(isKpiV2Enabled(), false, 'off unless switched on');

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const config of ['wrangler.jsonc', 'wrangler.staging.jsonc']) {
  assert.doesNotMatch(fs.readFileSync(path.join(root, config), 'utf8'), /KPI_V2_ENABLED/, `${config} must not switch v2 on`);
}
for (const file of ['salary-distribution.ts', 'salary-deduction-report.ts']) {
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'src/lib', file), 'utf8'), /kpi/i, 'KPI must not reach pay');
}
for (const route of ['v2/route.ts', 'v2/tasks/route.ts']) {
  const src = fs.readFileSync(path.join(root, 'src/app/api/integrations/hr/kpi', route), 'utf8');
  assert.match(src, /requireHrIntegrationKey\(req\)/);
  assert.doesNotMatch(src, /\.(create|update|upsert|delete)(Many)?\(|computeAndStore/);
}

dataTests().then(hrmTests).then(outageTest).then(
  () => console.log('OK: KPI v2'),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
