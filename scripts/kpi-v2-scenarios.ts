/**
 * The 13 acceptance scenarios of the performance system on a real database: two invented branches, January 2027.
 *   Local:   DATABASE_URL=file:/path/to/copy.db npx tsx scripts/kpi-v2-scenarios.ts
 *   Staging: NODE_USE_ENV_PROXY=1 npx tsx scripts/kpi-v2-scenarios.ts --staging
 *            (needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN; add --clean to remove its rows afterwards)
 *   --out=file.json writes the results next to the v1 score of the same people.
 * Replaces only its own `kpitest-` rows. Shifts are made up here: nothing is read from the HRM.
 * The 500 employee run is scripts/kpi-v2-scale.ts.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { PrismaD1 } from '@prisma/adapter-d1';
import { computeAndStoreEmployeeKpi } from '../src/lib/kpi-compute';
import { createIssuesFromFailedAnswers } from '../src/lib/issue-lifecycle';
import { computeAndStoreKpiV2, readKpiV2Results } from '../src/lib/kpi-v2-data';
import { emptyDuty } from '../src/lib/kpi-v2-duty';
import { toDutySnapshot } from '../src/lib/kpi-v2-hrm-client';

const STAGING_D1_ID = '9d1e8590-38c8-4cf8-afe0-ca21a7bcc91c';
const id = (s: string) => `kpitest-${s}`;
const A = id('branch');
const B = id('branch-2');
const DAYS = Array.from({ length: 31 }, (_, i) => `2027-01-${String(i + 1).padStart(2, '0')}`);
const D = (n: number) => DAYS[n - 1];
const at = (day: string, hm: string) => new Date(`${day}T${hm}:00+03:00`);
const nextDay = (day: string) => new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);

type Shift = [start: string, end: string, branch?: 'A' | 'B'];
type Person = {
  key: string;
  name: string;
  home?: 'A' | 'B';
  type?: 'full_time' | 'part_time';
  station?: 'barista' | 'kitchen';
  /** Published duty on day n, 'leave', or null when nothing is published. */
  duty: (n: number) => Shift | 'leave' | null;
  photos?: boolean;
  notes?: number[];
  status?: string;
};
const LEAVE = [10, 11, 12, 13, 14];
const SWAP_DAY = 20;
const STAFF: Person[] = [
  { key: 'am', name: 'اختبار: باريستا الصباح', type: 'full_time', station: 'barista', duty: (n) => (LEAVE.includes(n) ? 'leave' : ['08:00', '16:00']), notes: [9, 8, 9] },
  { key: 'sub', name: 'اختبار: البديل (بارت تايم)', type: 'part_time', station: 'barista', duty: (n) => (LEAVE.includes(n) || n === SWAP_DAY ? ['08:00', '14:00'] : ['16:00', '22:00']) },
  { key: 'pm', name: 'اختبار: باريستا المساء، شفته بعد منتصف الليل', type: 'full_time', station: 'barista', duty: () => ['18:00', '02:00'], notes: [8, 8, 8] },
  { key: 'cook', name: 'اختبار: مطبخ، نُقل بين فرعين', type: 'full_time', station: 'kitchen', duty: (n) => ['08:00', '16:00', n <= 15 ? 'A' : 'B'], notes: [9, 9, 9] },
  { key: 'noPhoto', name: 'اختبار: فل تايم لا يصوّر وينفّذ مهامه', type: 'full_time', station: 'barista', duty: () => ['08:00', '16:00'], photos: false, notes: [9, 9, 10] },
  { key: 'few', name: 'اختبار: فل تايم بمهام قليلة', type: 'full_time', station: 'barista', duty: () => ['08:00', '16:00'], notes: [10, 10, 10] },
  { key: 'noShift', name: 'اختبار: فل تايم بدون شفت منشور', type: 'full_time', station: 'barista', duty: () => null, notes: [9, 9, 9] },
  { key: 'test', name: 'test KPI', type: 'full_time', station: 'barista', duty: () => ['08:00', '16:00'], notes: [9, 9, 9] },
  { key: 'stopped', name: 'اختبار: حساب متوقف', type: 'full_time', station: 'barista', duty: () => null, status: 'terminated' },
];
const MANAGERS = [
  { key: 'manager', name: 'اختبار: مدير لا يصوّر وفرعه جيد', home: 'A' as const },
  { key: 'manager-2', name: 'اختبار: مدير الفرع الثاني', home: 'B' as const },
];
/** key, photo type, station, branch, slot, window, who the app can send it to */
const SCHEDULES = [
  ['cal', 'coffee_machine_calibration', 'barista', 'A', 'morning', '08:00', '13:30', ['am', 'sub', 'few']],
  ['floor', 'floor_cleaning', 'barista', 'A', 'morning', '08:00', '13:30', ['am', 'sub', 'few']],
  ['evening', 'table_cleaning', 'barista', 'A', 'evening', '18:00', '22:00', ['pm', 'sub']],
  ['night', 'floor_cleaning', 'barista', 'A', 'night', '00:00', '02:00', ['pm', 'sub']],
  ['grill', 'grill_temperature_check', 'kitchen', 'A', 'morning', '08:00', '13:30', ['cook', 'sub']],
  ['grill-pm', 'grill_temperature_check', 'kitchen', 'A', 'evening', '17:00', '21:00', ['cook', 'sub']],
  ['grill-b', 'grill_temperature_check', 'kitchen', 'B', 'morning', '08:00', '13:30', ['cook']],
] as const;
const RULES = [
  { branchId: A, station: 'barista', shift: 'morning', primaryEmployeeId: id('am'), substituteEmployeeId: id('sub') },
  { branchId: A, station: 'barista', shift: 'evening', primaryEmployeeId: id('pm'), substituteEmployeeId: null },
  { branchId: A, station: 'kitchen', shift: 'morning', primaryEmployeeId: id('cook'), substituteEmployeeId: null },
  { branchId: B, station: 'kitchen', shift: 'all', primaryEmployeeId: id('cook'), substituteEmployeeId: null },
];
const branchOf = (key: string) => (key === 'B' ? B : A);

/** The staging D1 through Cloudflare's REST API: only the calls that the Prisma adapter makes. */
function stagingD1OverHttp() {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env;
  if (!account || !token) throw new Error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are needed');
  const send = async (sql: string, params: unknown[]) => {
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${STAGING_D1_ID}/raw`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql, params }),
    });
    const body = (await res.json()) as {
      success: boolean;
      errors: { message: string }[];
      result: { results: { columns: string[]; rows: unknown[][] }; meta: Record<string, unknown> }[];
    };
    if (!body.success) throw new Error(`D1 ${res.status}: ${body.errors.map((e) => e.message).join('; ')}`);
    return body.result[0];
  };
  return {
    prepare: (sql: string) => ({
      bind: (...params: unknown[]) => ({
        run: async () => ({ success: true, results: [], meta: (await send(sql, params)).meta }),
        raw: async () => {
          const { results } = await send(sql, params);
          return [results.columns, ...results.rows];
        },
      }),
    }),
  };
}

async function open() {
  if (!process.argv.includes('--staging')) {
    if (!process.env.DATABASE_URL?.startsWith('file:')) throw new Error('DATABASE_URL must be a local file');
    return { prisma: new PrismaClient(), close: async () => {} };
  }
  return { prisma: new PrismaClient({ adapter: new PrismaD1(stagingD1OverHttp() as never) }), close: async () => {} };
}

/** D1 takes at most 100 parameters a query. */
async function inChunks<T>(rows: T[], size: number, run: (chunk: T[]) => Promise<unknown>) {
  const chunks: T[][] = [];
  for (let i = 0; i < rows.length; i += size) chunks.push(rows.slice(i, i + size));
  for (let i = 0; i < chunks.length; i += 6) await Promise.all(chunks.slice(i, i + 6).map(run));
}

async function reset(prisma: PrismaClient) {
  const mine = { startsWith: 'kpitest-' };
  const here = { in: [A, B] };
  for (const branch of [A, B]) {
    await prisma.kpiV2TaskOwner.deleteMany({ where: { taskOccurrenceId: { startsWith: `photo:${branch}:` } } });
  }
  await prisma.kpiV2TaskTransfer.deleteMany({ where: { branchId: here } });
  await prisma.kpiV2Responsibility.deleteMany({ where: { branchId: here } });
  await prisma.kpiV2Result.deleteMany({ where: { branchId: here } });
  await prisma.kpiPeriodScore.deleteMany({ where: { employeeId: mine } });
  await prisma.kpiV2EmployeeSetting.deleteMany({ where: { employeeId: mine } });
  await prisma.photoCheckEmployeeSetting.deleteMany({ where: { employeeId: mine } });
  await prisma.kpiV2EmployeeAssignment.deleteMany({ where: { employeeId: mine } });
  await prisma.kpiV2IssueStation.deleteMany({ where: { issueId: mine } });
  await prisma.kpiV2QuestionStation.deleteMany({ where: { templateId: mine } });
  await prisma.issue.deleteMany({ where: { branchId: here } });
  await prisma.photoCheckSubmission.deleteMany({ where: { branchId: here } });
  await prisma.photoCheckTask.deleteMany({ where: { branchId: here } });
  await prisma.photoCheckSchedule.deleteMany({ where: { id: mine } });
  await prisma.inspectionTask.deleteMany({ where: { branchId: here } });
  await prisma.inspectionSchedule.deleteMany({ where: { id: mine } });
  await prisma.managementFormSubmission.deleteMany({ where: { branchId: here } });
  await prisma.formTemplateVersion.deleteMany({ where: { id: mine } });
  await prisma.managementFormTemplate.deleteMany({ where: { id: mine } });
  await prisma.hrNote.deleteMany({ where: { id: mine } });
  await prisma.employee.deleteMany({ where: { id: mine } });
  await prisma.user.deleteMany({ where: { id: mine } });
  await prisma.branch.deleteMany({ where: { id: here } });
}

const taskRow = (schedule: string, day: string, who: string) => id(`${schedule}-${day}-${who}`);

async function seed(prisma: PrismaClient) {
  await prisma.branch.create({ data: { id: A, name: 'فرع اختبار KPI' } });
  await prisma.branch.create({ data: { id: B, name: 'فرع اختبار KPI 2' } });
  // Signs the HR notes. The hash matches no password, so nobody can log in with it.
  await prisma.user.create({ data: { id: id('hr'), email: 'kpitest-hr@invalid.local', passwordHash: '!', role: 'qc' } });
  for (const m of MANAGERS) {
    await prisma.employee.create({ data: { id: id(m.key), name: m.name, role: 'manager', branchId: branchOf(m.home), salaryAmount: 1 } });
  }
  for (const p of STAFF) {
    await prisma.employee.create({
      data: { id: id(p.key), name: p.name, role: 'staff', branchId: branchOf(p.home ?? 'A'), status: p.status ?? 'active', salaryAmount: 1 },
    });
    await prisma.photoCheckEmployeeSetting.create({ data: { employeeId: id(p.key), required: p.photos !== false, updatedById: 'kpitest' } });
  }
  const notes = STAFF.flatMap((p) =>
    (p.notes ?? []).map((score, i) => ({
      id: id(`note-${p.key}-${i}`),
      employeeId: id(p.key),
      reviewerId: id('hr'),
      score,
      reason: 'اختبار',
      createdAt: at(D(8 + i * 8), '12:00'),
    }))
  );
  await inChunks(notes, 14, (data) => prisma.hrNote.createMany({ data }));
  for (const r of RULES) await prisma.kpiV2Responsibility.create({ data: { ...r, updatedById: 'kpitest' } });

  const rows = [];
  for (const [key, code, groupKey, branch, slotKey, start, due, who] of SCHEDULES) {
    const type = await prisma.photoCheckType.findUnique({ where: { code } });
    const typeId = type?.id ?? (await prisma.photoCheckType.create({ data: { code, groupKey, titleEn: code, titleAr: code } })).id;
    // Inactive, so the app's own scheduler never adds to them.
    await prisma.photoCheckSchedule.create({
      data: { id: id(key), typeId, branchId: branchOf(branch), slotKey, slotLabelEn: slotKey, slotLabelAr: slotKey, active: false },
    });
    for (const day of DAYS) {
      for (const p of who) {
        rows.push({
          id: taskRow(key, day, p),
          scheduleId: id(key),
          typeId,
          assigneeEmployeeId: id(p),
          branchId: branchOf(branch),
          periodKey: day,
          slotKey,
          windowStartAt: at(day, start),
          dueAt: at(day, due),
        });
      }
    }
  }
  await inChunks(rows, 7, (data) => prisma.photoCheckTask.createMany({ data }));

  // A daily check without photos for the person who does not photograph, and three for the one with few tasks.
  const form = { category: 'operations', title: 'اختبار: مهمة شخصية', fieldsJson: '[]' };
  await prisma.managementFormTemplate.create({ data: { id: id('form'), ...form } });
  await prisma.formTemplateVersion.create({ data: { id: id('version'), templateId: id('form'), versionNumber: 1, ...form } });
  for (const [who, days] of [['noPhoto', DAYS], ['few', DAYS.slice(0, 3)]] as const) {
    const scheduleId = id(`own-${who}`);
    await prisma.inspectionSchedule.create({
      data: { id: scheduleId, templateId: id('form'), templateVersionId: id('version'), branchId: A, employeeId: id(who), active: false },
    });
    await inChunks([...days], 6, (chunk) =>
      prisma.managementFormSubmission.createMany({
        data: chunk.map((day) => ({
          id: id(`own-${who}-${day}-sent`),
          templateId: id('form'),
          templateVersionId: id('version'),
          employeeId: id(who),
          branchId: A,
          answersJson: '{}',
          status: 'approved',
          reviewedAt: at(day, '15:00'),
          submittedAt: at(day, '11:00'),
        })),
      })
    );
    await inChunks([...days], 6, (chunk) =>
      prisma.inspectionTask.createMany({
        data: chunk.map((day) => ({
          id: id(`own-${who}-${day}`),
          scheduleId,
          templateVersionId: id('version'),
          assigneeEmployeeId: id(who),
          branchId: A,
          periodKey: day,
          createdAt: at(day, '08:00'),
          dueAt: at(day, '13:00'),
          status: 'completed',
          submittedAt: at(day, '11:00'),
          submissionId: id(`own-${who}-${day}-sent`),
        })),
      })
    );
  }
}

type HrmDay = { date: string; branchId: string; status: string; shiftStart: string | null; shiftEnd: string | null; stationRef?: string | null; shiftOccurrenceId?: string };

/** What the HRM would answer once it publishes shifts and sends employment type and station. */
function hrmAnswer(swapped = false) {
  const people = [...STAFF, ...MANAGERS.map((m): Person => ({ ...m, duty: () => ['09:00', '18:00', m.home] }))];
  return toDutySnapshot(
    {
      apiVersion: 2,
      stations: ['A', 'B'].flatMap((branchId) => ['barista', 'kitchen'].map((stationId) => ({ stationRef: `stn-${branchId}-${stationId}`, stationId, branchId }))),
      employees: people.map((p) => ({
        employeeId: p.key,
        employmentType: p.type,
        stationRef: p.station ? `stn-${p.home ?? 'A'}-${p.station}` : null,
        active: true,
        // The 31st of December too: its night shift runs into the 1st.
        days: ['2026-12-31', ...DAYS].flatMap((date, n): HrmDay[] => {
          const duty: Shift | 'leave' | null = swapped && p.key === 'am' && n === SWAP_DAY ? ['15:00', '23:00'] : p.duty(n);
          if (!duty) return [];
          if (duty === 'leave') return [{ date, branchId: 'A', status: 'approved_leave', shiftStart: null, shiftEnd: null }];
          const [shiftStart, shiftEnd, branch = p.home ?? 'A'] = duty;
          return [{ date, branchId: branch, status: 'on_duty', shiftStart, shiftEnd, stationRef: p.station ? `stn-${branch}-${p.station}` : null, shiftOccurrenceId: `${p.key}:${date}` }];
        }),
      })),
      // As the HRM answers today: no opening calendar.
      branches: ['A', 'B'].map((branchId) => ({ branchId, days: DAYS.map((date) => ({ date, open: null })) })),
      responsibilities: MANAGERS.map((m) => ({ branchId: m.home, employeeId: m.key, from: '2027-01-01', to: null })),
    },
    { employees: Object.fromEntries(people.map((p) => [p.key, id(p.key)])), branches: { A, B } }
  );
}

type Sent = { schedule: string; day: string; by: string; review: string };
async function send(prisma: PrismaClient, sent: Sent[]) {
  const schedules = new Map(SCHEDULES.map((s) => [s[0] as string, s]));
  const types = new Map((await prisma.photoCheckType.findMany({ select: { id: true, code: true } })).map((t) => [t.code, t.id]));
  await inChunks(sent, 8, (chunk) =>
    prisma.photoCheckSubmission.createMany({
      data: chunk.map((s) => {
        const [, code, , branch, , start] = schedules.get(s.schedule)!;
        return {
          id: `${taskRow(s.schedule, s.day, s.by)}-sent`,
          taskId: taskRow(s.schedule, s.day, s.by),
          employeeId: id(s.by),
          branchId: branchOf(branch),
          typeId: types.get(code),
          uploadPath: 'kpitest',
          status: s.review,
          submittedAt: new Date(at(s.day, start).getTime() + 45 * 60_000),
        };
      }),
    })
  );
  await inChunks(sent, 80, (chunk) =>
    prisma.photoCheckTask.updateMany({ where: { id: { in: chunk.map((s) => taskRow(s.schedule, s.day, s.by)) } }, data: { status: 'completed' } })
  );
}

async function main() {
  const { prisma, close } = await open();
  try {
    await reset(prisma);
    await seed(prisma);
    const people = () =>
      prisma.employee.findMany({
        where: { id: { startsWith: 'kpitest-' } },
        select: { id: true, salaryAmount: true, employmentType: true, status: true, updatedAt: true },
        orderBy: { id: 'asc' },
      });
    const before = await people();
    const passed: string[] = [];
    const check = (name: string, run: () => void) => {
      run();
      passed.push(name);
      console.log(`OK  ${name}`);
    };
    const compute = (asOf: Date, duty = hrmAnswer(true)) => computeAndStoreKpiV2(prisma, '2027-01', { asOf, duty });
    const read = async () => {
      const rows = [
        ...(await readKpiV2Results(prisma, { period: '2027-01', branchId: A })),
        ...(await readKpiV2Results(prisma, { period: '2027-01', branchId: B })),
      ];
      const map = new Map(rows.map((r) => [r.subjectId.replace(/^kpitest-/, ''), r]));
      return {
        map,
        get: (key: string) => map.get(key)!,
        part: (key: string, name: string) => map.get(key)!.parts!.find((p) => p.key === name)!,
      };
    };
    const owners = async () =>
      new Map(
        (
          await prisma.kpiV2TaskOwner.findMany({ where: { taskOccurrenceId: { startsWith: 'photo:kpitest-' } } })
        ).map((o) => {
          const [, , schedule, day] = o.taskOccurrenceId.split(':');
          return [`${schedule.replace('kpitest-', '')}:${day}`, { by: o.employeeId.replace('kpitest-', ''), shiftId: o.shiftId }];
        })
      );
    const moves = async () =>
      (await prisma.kpiV2TaskTransfer.findMany({ where: { branchId: A } })).map((m) => ({
        task: m.taskOccurrenceId.split(':').slice(2).join(':').replace('kpitest-', ''),
        from: m.fromEmployeeId.replace('kpitest-', ''),
        to: m.toEmployeeId?.replace('kpitest-', '') ?? null,
        reason: m.reason,
      }));

    // The evening before the month: tasks get their owners. Then one shift changes before its day.
    await compute(at('2026-12-31', '20:00'), hrmAnswer(false));
    const first = await owners();
    const firstMoves = await moves();
    await compute(at('2026-12-31', '21:00'));
    const owner = await owners();
    const allMoves = await moves();

    check('مسؤول المحطة بإجازة: مهامه للبديل، والتحويل مسجّل', () => {
      for (const n of LEAVE) for (const s of ['cal', 'floor']) assert.equal(owner.get(`${s}:${D(n)}`)?.by, 'sub');
      assert.equal(owner.get(`cal:${D(9)}`)?.by, 'am');
      assert.equal(firstMoves.filter((m) => m.from === 'am' && m.to === 'sub' && m.reason === 'ON_LEAVE').length, 10);
    });
    check('تغيير الشفت بعد التوزيع: المهمة انتقلت قبل وقتها ومسجّلة', () => {
      assert.equal(first.get(`cal:${D(SWAP_DAY)}`)?.by, 'am');
      assert.equal(owner.get(`cal:${D(SWAP_DAY)}`)?.by, 'sub');
      assert.equal(allMoves.length - firstMoves.length, 2);
    });
    check('شفت بعد منتصف الليل: مهمة 12 إلى 2 لصاحب شفت الليلة السابقة', () => {
      for (const n of [1, 2, 31]) assert.equal(owner.get(`night:${D(n)}`)?.by, 'pm');
      assert.equal(owner.get(`night:${D(2)}`)?.shiftId, `pm:${D(1)}`);
    });

    // The month happens. Everybody does their tasks; `pm` misses six evenings and gets four rejected.
    const sent: Sent[] = [...owner].flatMap(([key, { by }]) => {
      const [schedule, day] = key.split(':');
      const n = DAYS.indexOf(day) + 1;
      if (schedule === 'evening' && n % 5 === 0) return [];
      const review = schedule === 'night' && n % 8 === 0 ? 'rejected' : schedule === 'cal' && n > 26 ? 'submitted' : 'approved';
      return [{ schedule, day, by, review }];
    });
    // Nobody owns the evening grill. The part-timer does 20 of them.
    sent.push(...DAYS.slice(0, 20).map((day) => ({ schedule: 'grill-pm', day, by: 'sub', review: 'approved' })));
    await send(prisma, sent);
    // Three barista violations in the evening, one of them reported twice while open, all closed late or not at all.
    const issues = [
      ['v1', 'نظافة البار', 'bar', 5, '20:00', 'barista'],
      ['v1-again', 'نظافة البار', 'bar', 6, '20:00', 'barista'],
      ['v2', 'حرارة الحليب', 'milk', 7, '21:00', 'barista'],
      ['v3', 'ترتيب الثلاجة', 'fridge', 9, '20:30', 'barista'],
      // Fixed the same day; QC verified it weeks later. The wording says barista, the station id says kitchen.
      ['fixed', 'باريستا: نظافة الشواية', 'grill', 8, '09:00', 'kitchen'],
      // Raised on the last evening: its time limit has not passed when the month is calculated.
      ['fresh', 'أرضية البار', 'floor', 31, '23:00', 'barista'],
    ] as const;
    for (const [key, questionLabel, questionKey, n, hm, stationId] of issues) {
      const createdAt = at(D(n), hm);
      await prisma.issue.create({
        data: { id: id(key), sourceAnswerId: id(key), branchId: A, questionKey, questionLabel, severity: 'medium', createdAt },
      });
      await prisma.kpiV2IssueStation.create({ data: { issueId: id(key), stationId, createdAt } });
    }
    await prisma.issueEvent.create({ data: { issueId: id('fixed'), toStatus: 'fixed', createdAt: at(D(8), '13:00') } });
    await prisma.issue.update({
      where: { id: id('fixed') },
      data: { status: 'closed', verifiedAt: at(D(30), '12:00'), closedAt: at(D(30), '12:00') },
    });
    // A failed answer on a real form: the violation takes the station id of its question.
    await prisma.kpiV2QuestionStation.create({
      data: { templateId: id('form'), questionKey: 'clean', stationId: 'kitchen', updatedById: 'kpitest' },
    });
    const raised = await createIssuesFromFailedAnswers(prisma, {
      submissionId: id(`own-noPhoto-${D(1)}-sent`),
      inspectionTaskId: null,
      branchId: A,
      answers: { clean: 'no' },
      fields: [{ key: 'clean', label: 'باريستا: نظيف؟', type: 'select', options: ['yes', 'no'], passValues: ['yes'], failValues: ['no'] }],
      defaultAssigneeEmployeeId: null,
    });
    const raisedStation = await prisma.kpiV2IssueStation.findUnique({ where: { issueId: raised.issueIds[0] } });
    await prisma.kpiV2IssueStation.deleteMany({ where: { issueId: { in: raised.issueIds } } });
    await prisma.issue.deleteMany({ where: { id: { in: raised.issueIds } } });
    await prisma.kpiV2QuestionStation.deleteMany({ where: { templateId: id('form') } });

    const end = at('2027-02-01', '12:00');
    await compute(end);
    const waiting = await read();
    await prisma.photoCheckSubmission.updateMany({ where: { branchId: A, status: 'submitted' }, data: { status: 'approved' } });
    await compute(end);
    const r = await read();

    check('موظف صباحي ومخالفة مسائية: لا تؤثر عليه، وتظهر على الشفت المسائي', () => {
      const issue = (key: string) => (r.get(key).parts ? r.part(key, 'stationQuality') : r.get(key)).components.find((c) => c.key === 'issue_resolution')!;
      assert.equal(issue('am').evidenceCount, 0);
      assert.equal(issue('pm').score, 0);
      assert.equal(issue('branch:evening').evidenceCount, 3);
      // Only the kitchen one that was fixed the same morning.
      assert.deepEqual([issue('branch:morning').evidenceCount, issue('branch:morning').score], [1, 100]);
    });
    check('المحطة من رقمها الثابت وليس من نص السؤال', () => {
      assert.equal(raisedStation?.stationId, 'kitchen');
      const list = new Map(r.get('branch').violationList!.map((v) => [v.issueId.replace('kpitest-', ''), v]));
      assert.equal(list.get('fixed')!.stationId, 'kitchen');
    });
    check('مخالفة عولجت بوقتها وتأخر QC بتأكيدها: ضمن المهلة', () => {
      const fixed = r.get('branch').violationList!.find((v) => v.issueId === id('fixed'))!;
      assert.deepEqual([fixed.state, fixed.verified], ['fixed_in_time', true]);
    });
    check('مخالفة مفتوحة لم تنتهِ مهلتها: ليست إخفاقًا', () => {
      assert.equal(r.get('branch').violations.within_deadline, 1);
      assert.equal(r.get('branch').violations.overdue, 3);
    });
    check('غير منطبق منفصل عن الناقص', () => {
      assert.deepEqual([r.get('am').counts.notApplicable, r.get('am').counts.dutyUnknown], [r.get('am').counts.excluded, 0]);
      const state = r.get('branch-2').components.find((c) => c.key === 'issue_resolution')!.state;
      assert.deepEqual([state, r.get('branch-2').evidenceCoverage.formulaWeight], ['not_applicable', 1]);
    });
    check('الموظف: QC يعطي 30% مهامه و30% جودة محطته، والعلامة النهائية في الـHR', () => {
      for (const key of ['am', 'pm', 'cook', 'noPhoto']) {
        const parts = r.get(key).parts!;
        assert.deepEqual(parts.map((p) => [p.key, p.weight]), [['ownTasks', 30], ['stationQuality', 30]]);
        assert.ok(parts.every((p) => p.score != null), key);
        assert.deepEqual([r.get(key).score, r.get(key).preliminaryScore, r.get(key).reasonCode], [null, null, 'OK']);
      }
    });
    check('فل تايم لا يصوّر وينفّذ مهامه: نتيجة كاملة بدون أي خصم', () => {
      assert.equal(r.part('noPhoto', 'ownTasks').score, 100);
      assert.equal(r.part('noPhoto', 'ownTasks').counts.required, 31);
      assert.equal(r.part('noPhoto', 'stationQuality').score, 100);
    });
    check('مدير لا يصوّر وفرعه جيد: 50/30/20 بدون صور', () => {
      assert.deepEqual(r.get('manager').parts!.map((p) => [p.key, p.weight]), [['branchQuality', 50], ['teamFollowUp', 30], ['correctiveActions', 20]]);
      assert.equal(sent.filter((s) => s.by === 'manager').length, 0);
      assert.ok(r.part('manager', 'branchQuality').score! > 90);
      assert.deepEqual([r.get('manager').score, r.get('manager').preliminaryScore, r.get('manager').reasonCode], [null, null, 'OK']);
    });
    check('بدون مخالفات ليس نقصًا: وزنها موزّع على الباقي', () => {
      const m = r.get('manager-2');
      assert.deepEqual([m.parts![2].counted, m.reasonCode, m.gaps], [false, 'OK', []]);
    });
    check('بارت تايم ساهم: عمله مسجّل ومحسوب على الفرع، بدون تقييم شخصي', () => {
      assert.deepEqual([r.get('sub').rated, r.get('sub').score], [false, null]);
      assert.equal(r.get('sub').sharedTasksPerformed!.completed, 20);
      assert.equal(r.get('sub').counts.completed, 12);
    });
    check('الإجازة خارج الحساب', () => assert.deepEqual([r.get('am').counts.required, r.get('am').counts.missed], [50, 0]));
    check('مهمة غير مسندة لأحد: على الفرع فقط', () => {
      assert.ok(DAYS.every((day) => !owner.has(`grill-pm:${day}`)));
      assert.equal(r.get('branch:kitchen').counts.missed, 11 + 16);
      assert.equal(r.get('cook').counts.missed, 0);
    });
    check('مراجعة QC متأخرة: لم تخفض العلامة قبل المراجعة', () => {
      assert.equal(waiting.get('am').counts.pendingQc, 5);
      for (const p of ['ownTasks', 'stationQuality']) assert.equal(waiting.part('am', p).score, r.part('am', p).score);
    });
    check('موظف نُقل بين فرعين: نتيجة واحدة من الفرعين', () => {
      assert.equal(r.get('cook').counts.required, 31);
      assert.equal(r.part('cook', 'stationQuality').counts.required, 31);
    });
    check('لا تكرار: المهمة مرة واحدة، والمخالفة المكررة مرة واحدة', () => {
      const branch = r.get('branch');
      // Six photo tasks a day, and the 34 personal checks. Up to three people were sent each photo task.
      assert.equal(branch.counts.required, 31 * 6 + 34);
      assert.equal(branch.components.find((c) => c.key === 'issue_resolution')!.evidenceCount, 4);
      const sum = (keys: string[]) => keys.reduce((n, k) => n + r.get(k).counts.required, 0);
      assert.equal(sum(['branch:morning', 'branch:evening']), branch.counts.required);
      assert.ok(r.get('pm').parts!.every((p) => p.key === 'stationQuality' || p.components.every((c) => c.key !== 'issue_resolution')));
    });
    check('مهام قليلة جدًا: بيانات غير كافية وليست علامة عالية', () =>
      assert.deepEqual([r.part('few', 'ownTasks').score, r.get('few').gaps], [null, ['FEW_TASKS']]));
    check('بدون شفت منشور: لا يمكن تقييمه، وليس صفرًا', () =>
      assert.deepEqual([r.get('noShift').score, r.get('noShift').preliminaryScore, r.get('noShift').gaps[0]], [null, null, 'NO_PUBLISHED_SHIFT']));
    check('الحساب التجريبي والمتوقف خارج النتائج', () => assert.deepEqual([r.get('test'), r.get('stopped')], [undefined, undefined]));

    const outage = await compute(at('2027-02-01', '13:00'), emptyDuty('unavailable'));
    const kept = await read();
    check('انقطاع الـAPI: آخر نتيجة صحيحة بقيت كما هي', () => {
      assert.equal(outage.changed, 0);
      for (const [key, row] of r.map) assert.deepEqual([kept.get(key).score, kept.get(key).parts, kept.get(key).dataThrough], [row.score, row.parts, row.dataThrough]);
    });
    await compute(at('2027-02-01', '14:00'), emptyDuty('not_linked'));
    const still = await read();
    check('فصل الربط بالخطأ: نتائج الموظفين والفروع لا تُمسح', () => {
      for (const [key, row] of r.map) if (row.reasonCode === 'OK' && row.rated) assert.deepEqual([still.get(key).score, still.get(key).parts], [row.score, row.parts], key);
    });
    await compute(end);
    const again = await compute(end);
    check('إعادة الحساب تعطي نفس النتيجة', () => assert.equal(again.changed, 0));
    const old = await computeAndStoreKpiV2(prisma, '2026-12', { asOf: end, duty: hrmAnswer() });
    check('لا شيء قبل 1/1/2027', () => assert.deepEqual(old, { results: 0, changed: 0 }));

    // The old formula on the same people and month.
    const rated = [...STAFF.filter((p) => p.status !== 'terminated'), ...MANAGERS];
    const comparison = [];
    for (const p of rated) {
      const legacy = await computeAndStoreEmployeeKpi(prisma, id(p.key), '2027-01');
      const now = r.get(p.key);
      comparison.push({
        key: p.key,
        name: p.name,
        old: legacy.displayTotal,
        new: now?.score ?? null,
        rated: now ? now.rated : null,
        gaps: now?.gaps ?? [],
        parts: now?.parts?.map((x) => ({ key: x.key, weight: x.weight, counted: x.counted, score: x.score })) ?? null,
        counts: now?.counts ?? null,
      });
    }
    const after = await people();
    check('الراتب ونوع العقد والحساب لم تتغير', () => assert.deepEqual(after, before));

    for (const c of comparison) {
      console.log(`    ${c.name}: old ${c.old ?? '-'} new ${c.new ?? '-'} ${c.gaps.join(',')} ${c.parts?.map((p) => `${p.key}=${p.score ?? '-'}`).join(' ') ?? ''}`);
    }
    for (const [key, x] of r.map) if (!x.parts && !['employee', 'leader'].includes(x.scope)) console.log(`    ${key}: ${x.score ?? '-'} ${x.reasonCode}`);
    console.log(`${passed.length} checks passed.`);
    const out = process.argv.find((a) => a.startsWith('--out='))?.slice(6);
    if (out) {
      const areas = [...r.map].filter(([, x]) => ['branch', 'shift', 'station'].includes(x.scope)).map(([key, x]) => ({ key, score: x.score, counts: x.counts }));
      fs.writeFileSync(out, JSON.stringify({ passed, comparison, areas }, null, 1));
    }
    if (process.argv.includes('--clean')) await reset(prisma);
  } finally {
    await prisma.$disconnect();
    await close();
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
