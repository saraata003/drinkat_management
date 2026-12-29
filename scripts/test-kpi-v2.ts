import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PrismaClient } from '@prisma/client';
import { emptyDuty, type DutyDay, type DutySnapshot } from '../src/lib/kpi-v2-duty';
import {
  classifyTaskScope,
  computeKpiV2,
  distributeEmployeeTasks,
  taskEvidence,
  type KpiOccurrence,
  type KpiV2Input,
  type KpiV2Issue,
} from '../src/lib/kpi-v2-engine';
import {
  isKpiV2Enabled,
  loadPhotoOccurrences,
  parseKpiV2Period,
  saveKpiV2Result,
} from '../src/lib/kpi-v2-data';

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
const part = (r: { components: { key: string; score: number | null; counted: boolean }[] }, key: string) =>
  r.components.find((c) => c.key === key)!;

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
    assert.equal(get(id).reasonCode, 'NO_TASKS');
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

// 5. Late QC review changes the result; until then it is waiting, not final
{
  const occurrences = DAYS.map((d, i) => task(d, done(d, i < 30 ? 'approved' : 'pending')));
  const waiting = run({ occurrences }).branch;
  assert.equal(waiting.reasonCode, 'AWAITING_REVIEW');
  assert.equal(waiting.score, null);
  const reviewed = run({ occurrences: DAYS.map((d, i) => task(d, done(d, i < 30 ? 'approved' : 'rejected'))) }).branch;
  assert.equal(reviewed.reasonCode, 'OK');
  assert.ok(reviewed.score! < waiting.preliminaryScore!);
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
  assert.equal(branch.counts.required, 0, 'an owned task is not also a branch task');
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
  assert.equal(branch.counts.required, 0);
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
  assert.equal(moved.get('e1').score, 100);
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
  type Row = { id: string; revision: number; contentHash: string; periodEnded: boolean };
  const rows: Row[] = [];
  const store = {
    kpiV2Result: {
      findFirst: async () => [...rows].sort((a, b) => b.revision - a.revision)[0] ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) =>
        Object.assign(rows.find((r) => r.id === where.id)!, data),
      create: async ({ data }: { data: Row }) => rows.push({ ...data, id: `r${rows.length}` }),
    },
  } as unknown as PrismaClient;
  const occurrences = DAYS.map((d) => task(d, done(d)));
  const running = run({ occurrences, asOf: at(dayOf(12), '20:00') }).branch;
  const ended = run({ occurrences }).branch;
  assert.equal((await saveKpiV2Result(store, running, new Date())).revision, 1);
  assert.equal((await saveKpiV2Result(store, running, new Date())).revision, 1);
  assert.equal((await saveKpiV2Result(store, ended, new Date())).revision, 2);
  assert.equal(rows.length, 1);
  assert.equal((await saveKpiV2Result(store, { ...ended, formulaVersion: 'next' }, new Date())).revision, 3);
  assert.equal(rows.length, 2, 'a formula change after the period ended is traceable');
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

dataTests().then(
  () => console.log('OK: KPI v2'),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
