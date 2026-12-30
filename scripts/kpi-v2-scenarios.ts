/**
 * The KPI v2 rules on a real database, for one invented branch and January 2027.
 *   Local:   DATABASE_URL=file:/path/to/copy.db npx tsx scripts/kpi-v2-scenarios.ts
 *   Staging: NODE_USE_ENV_PROXY=1 npx tsx scripts/kpi-v2-scenarios.ts --staging
 *            (needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN; add --clean to remove its rows afterwards)
 * Replaces only its own `kpitest-` rows. Shifts are made up here: nothing is read from the HRM.
 */
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { PrismaD1 } from '@prisma/adapter-d1';
import { computeAndStoreKpiV2, readKpiV2Results } from '../src/lib/kpi-v2-data';
import { taskDifficulty } from '../src/lib/kpi-v2-engine';
import { toDutySnapshot } from '../src/lib/kpi-v2-hrm-client';

const STAGING_D1_ID = '9d1e8590-38c8-4cf8-afe0-ca21a7bcc91c';
const id = (s: string) => `kpitest-${s}`;
const BRANCH = id('branch');
const DAYS = Array.from({ length: 31 }, (_, i) => `2027-01-${String(i + 1).padStart(2, '0')}`);
const at = (day: string, hm: string) => new Date(`${day}T${hm}:00+03:00`);

type Person = {
  key: string;
  name: string;
  hrm: { employmentType?: string; active?: boolean; station?: string; jobTitleKey?: string };
  shift?: [string, string];
  onLeave?: boolean;
  kpiSwitch?: boolean;
  noPhotos?: boolean;
  station?: string;
  chosenShift?: string;
  status?: string;
};
const barista = { station: 'barista' };
const STAFF: Person[] = [
  { key: 'full1', name: 'اختبار: فل تايم أول', hrm: { employmentType: 'full_time', ...barista } },
  { key: 'full2', name: 'اختبار: فل تايم ثاني', hrm: { employmentType: 'full_time', jobTitleKey: 'baristaAssociate' } },
  { key: 'cook', name: 'اختبار: فل تايم مطبخ', hrm: { employmentType: 'full_time', jobTitleKey: 'kitchenSpecialist' } },
  { key: 'chosen', name: 'اختبار: بارت تايم مفعّل يدويًا', hrm: { employmentType: 'part_time', ...barista }, shift: ['08:00', '12:00'], kpiSwitch: true },
  { key: 'part', name: 'اختبار: بارت تايم', hrm: { employmentType: 'part_time', ...barista } },
  { key: 'switchedOff', name: 'اختبار: فل تايم أوقف له الـKPI', hrm: { employmentType: 'full_time', ...barista }, kpiSwitch: false },
  { key: 'leave', name: 'اختبار: فل تايم بإجازة', hrm: { employmentType: 'full_time', ...barista }, onLeave: true },
  { key: 'unknown', name: 'اختبار: نوع دوامه غير معروف', hrm: { ...barista } },
  { key: 'noPhoto', name: 'اختبار: يُقيَّم وغير مسؤول عن التصوير', hrm: { employmentType: 'full_time', ...barista }, noPhotos: true },
  { key: 'moved', name: 'اختبار: محطته مطبخ باختيارك', hrm: { employmentType: 'full_time', ...barista }, station: 'kitchen' },
  { key: 'midday', name: 'اختبار: شفته ظهر باختيارك', hrm: { employmentType: 'full_time', ...barista }, chosenShift: 'midday' },
  { key: 'stoppedHr', name: 'اختبار: معطّل في الـHR', hrm: { employmentType: 'full_time', active: false, ...barista } },
  { key: 'stoppedApp', name: 'اختبار: حسابه متوقف', hrm: { employmentType: 'full_time', ...barista }, status: 'terminated' },
];
const OWN_TYPES = [
  ['coffee_machine_calibration', 'barista'],
  ['espresso_shot_weight', 'barista'],
  ['portafilter_coffee_dose', 'barista'],
  ['grill_temperature_check', 'kitchen'],
] as const;
const SHARED_TYPES = [
  ['floor_cleaning', 'barista'],
  ['table_cleaning', 'barista'],
] as const;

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
  await prisma.kpiV2TaskOwner.deleteMany({ where: { taskOccurrenceId: { startsWith: `photo:${BRANCH}:` } } });
  await prisma.kpiV2Result.deleteMany({ where: { branchId: BRANCH } });
  await prisma.kpiV2EmployeeSetting.deleteMany({ where: { employeeId: mine } });
  await prisma.kpiV2EmployeeAssignment.deleteMany({ where: { employeeId: mine } });
  await prisma.photoCheckSubmission.deleteMany({ where: { branchId: BRANCH } });
  await prisma.photoCheckTask.deleteMany({ where: { branchId: BRANCH } });
  await prisma.photoCheckSchedule.deleteMany({ where: { id: mine } });
  await prisma.inspectionTask.deleteMany({ where: { branchId: BRANCH } });
  await prisma.inspectionSchedule.deleteMany({ where: { id: mine } });
  await prisma.managementFormSubmission.deleteMany({ where: { branchId: BRANCH } });
  await prisma.formTemplateVersion.deleteMany({ where: { id: mine } });
  await prisma.managementFormTemplate.deleteMany({ where: { id: mine } });
  await prisma.employee.deleteMany({ where: { id: mine } });
  await prisma.branch.deleteMany({ where: { id: BRANCH } });
}

async function seed(prisma: PrismaClient) {
  await prisma.branch.create({ data: { id: BRANCH, name: 'فرع اختبار KPI' } });
  const person = (key: string, name: string, role: string, status = 'active') =>
    prisma.employee.create({ data: { id: id(key), name, role, branchId: BRANCH, status, salaryAmount: 1 } });
  await person('manager', 'اختبار: مدير الفرع', 'manager');
  for (const p of STAFF) {
    await person(p.key, p.name, 'staff', p.status);
    await prisma.photoCheckEmployeeSetting.create({ data: { employeeId: id(p.key), required: !p.noPhotos, updatedById: 'kpitest' } });
    if (p.station || p.chosenShift) {
      await prisma.kpiV2EmployeeAssignment.create({
        data: { employeeId: id(p.key), station: p.station, shift: p.chosenShift, updatedById: 'kpitest' },
      });
    }
    if (p.kpiSwitch === undefined) continue;
    await prisma.kpiV2EmployeeSetting.create({ data: { employeeId: id(p.key), enabled: p.kpiSwitch, updatedById: 'kpitest' } });
  }
  const rows = [];
  for (const [code, groupKey] of [...OWN_TYPES, ...SHARED_TYPES]) {
    const type = await prisma.photoCheckType.findUnique({ where: { code } });
    const typeId = type?.id ?? (await prisma.photoCheckType.create({ data: { code, groupKey, titleEn: code, titleAr: code } })).id;
    // Inactive, so the app's own scheduler never adds to them.
    await prisma.photoCheckSchedule.create({
      data: { id: id(code), typeId, branchId: BRANCH, slotKey: 'morning', slotLabelEn: 'Morning', slotLabelAr: 'صباح', active: false },
    });
    for (const day of DAYS) {
      for (const p of STAFF) {
        rows.push({
          id: id(`${code}-${day}-${p.key}`),
          scheduleId: id(code),
          typeId,
          assigneeEmployeeId: id(p.key),
          branchId: BRANCH,
          periodKey: day,
          slotKey: 'morning',
          windowStartAt: at(day, '08:00'),
          dueAt: at(day, '13:30'),
        });
      }
    }
  }
  await inChunks(rows, 7, (data) => prisma.photoCheckTask.createMany({ data }));

  // One administrative check a day, named to the manager.
  const form = { category: 'qc', title: 'اختبار: جولة المدير', fieldsJson: '[]' };
  await prisma.managementFormTemplate.create({ data: { id: id('form'), ...form } });
  await prisma.formTemplateVersion.create({ data: { id: id('version'), templateId: id('form'), versionNumber: 1, ...form } });
  await prisma.inspectionSchedule.create({
    data: { id: id('round'), templateId: id('form'), templateVersionId: id('version'), branchId: BRANCH, employeeId: id('manager'), active: false },
  });
  await inChunks(DAYS, 7, (days) =>
    prisma.inspectionTask.createMany({
      data: days.map((day) => ({
        id: id(`round-${day}`),
        scheduleId: id('round'),
        templateVersionId: id('version'),
        assigneeEmployeeId: id('manager'),
        branchId: BRANCH,
        periodKey: day,
        createdAt: at(day, '08:00'),
        dueAt: at(day, '20:00'),
      })),
    })
  );
}

/** What the HRM would answer once it sends employment type, job title and station. */
function hrmAnswer() {
  const day = (date: string, p: Person | null) =>
    p?.onLeave
      ? { date, branchId: 'b', status: 'approved_leave', shiftStart: null, shiftEnd: null }
      : { date, branchId: 'b', status: 'on_duty', shiftStart: p?.shift?.[0] ?? '08:00', shiftEnd: p?.shift?.[1] ?? '16:00' };
  return toDutySnapshot(
    {
      apiVersion: 1,
      employees: [
        ...STAFF.map((p) => ({ employeeId: p.key, ...p.hrm, days: DAYS.map((d) => day(d, p)) })),
        { employeeId: 'manager', active: true, days: DAYS.map((d) => day(d, null)) },
      ],
      // Closed on the 31st: nothing that day may count.
      branches: [{ branchId: 'b', days: DAYS.map((date, i) => ({ date, open: i < 30 })) }],
      responsibilities: [{ branchId: 'b', employeeId: 'manager', from: '2027-01-01', to: null }],
    },
    { employees: Object.fromEntries(['manager', ...STAFF.map((p) => p.key)].map((k) => [k, id(k)])), branches: { b: BRANCH } }
  );
}

async function complete(prisma: PrismaClient, sent: { code: string; day: string; by: string; review: string }[]) {
  const types = new Map((await prisma.photoCheckType.findMany({ select: { id: true, code: true } })).map((t) => [t.code, t.id]));
  const taskId = (s: (typeof sent)[number]) => id(`${s.code}-${s.day}-${s.by}`);
  await inChunks(sent, 8, (chunk) =>
    prisma.photoCheckSubmission.createMany({
      data: chunk.map((s) => ({
        id: `${taskId(s)}-sent`,
        taskId: taskId(s),
        employeeId: id(s.by),
        branchId: BRANCH,
        typeId: types.get(s.code),
        uploadPath: 'kpitest',
        status: s.review,
        submittedAt: at(s.day, '10:00'),
      })),
    })
  );
  await inChunks(sent, 80, (chunk) =>
    prisma.photoCheckTask.updateMany({ where: { id: { in: chunk.map(taskId) } }, data: { status: 'completed' } })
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
    };

    // 1. The evening before the month: tasks get their owners.
    const duty = hrmAnswer();
    await computeAndStoreKpiV2(prisma, '2027-01', { asOf: at('2026-12-31', '22:00'), duty });
    const owners = (
      await prisma.kpiV2TaskOwner.findMany({ where: { taskOccurrenceId: { startsWith: `photo:${BRANCH}:` } } })
    ).map((o) => {
      const [, , schedule, day] = o.taskOccurrenceId.split(':');
      return { code: schedule.replace('kpitest-', ''), day, by: o.employeeId.replace('kpitest-', '') };
    });
    const mine = (key: string) => owners.filter((o) => o.by === key);
    const load = (key: string) => mine(key).reduce((n, o) => n + taskDifficulty(o.code), 0);
    check('كل مهمة قياس إلها صاحب واحد', () => assert.equal(owners.length, 4 * 31));
    check('المهام فقط للمفعّلين والموجودين بالدوام', () =>
      assert.deepEqual(new Set(owners.map((o) => o.by)), new Set(['full1', 'full2', 'cook', 'chosen', 'moved'])));
    check('كل واحد ضمن محطته', () => {
      assert.ok(['cook', 'moved'].every((k) => mine(k).every((o) => o.code === 'grill_temperature_check')));
      assert.ok(['full1', 'full2', 'chosen'].every((k) => mine(k).every((o) => o.code !== 'grill_temperature_check')));
    });
    check('المحطة المختارة هنا تغلب محطة الـHR', () => {
      assert.equal(mine('cook').length + mine('moved').length, 31);
      assert.ok(Math.abs(mine('cook').length - mine('moved').length) <= 1);
    });
    check('الشفت المختار: لا مهام خارج وقته', () => assert.equal(mine('midday').length, 0));
    check('غير مسؤول عن التصوير: لا مهام قياس له', () => assert.equal(mine('noPhoto').length, 0));
    check('نفس الدوام نفس الحمل، ونصف الدوام نصف الحمل', () => {
      assert.ok(Math.abs(load('full1') - load('full2')) <= 2);
      assert.ok(Math.abs(load('full1') / load('chosen') - 2) < 0.2);
    });

    // 2. The month happens: full1 does everything, full2 misses every fifth, a colleague covers two of full1's.
    const covered = new Set(mine('full1').slice(0, 2));
    await complete(prisma, [
      ...owners
        .filter((o) => o.by !== 'full2' || mine('full2').indexOf(o) % 5 !== 0)
        .map((o) => ({ ...o, by: covered.has(o) ? 'part' : o.by, review: 'approved' })),
      ...SHARED_TYPES.flatMap(([code]) => DAYS.slice(0, 24).map((day) => ({ code, day, by: 'part', review: 'approved' }))),
    ]);
    await inChunks(DAYS, 6, (days) =>
      prisma.managementFormSubmission.createMany({
        data: days.map((day) => ({
          id: id(`round-${day}-sent`),
          templateId: id('form'),
          templateVersionId: id('version'),
          employeeId: id('manager'),
          branchId: BRANCH,
          answersJson: '{}',
          status: 'approved',
          reviewedAt: at(day, '19:00'),
          submittedAt: at(day, '18:00'),
        })),
      })
    );
    await inChunks(DAYS, 8, (days) =>
      Promise.all(
        days.map((day) =>
          prisma.inspectionTask.update({
            where: { id: id(`round-${day}`) },
            data: { status: 'completed', submittedAt: at(day, '18:00'), submissionId: id(`round-${day}-sent`) },
          })
        )
      )
    );

    // 3. After the month: final results.
    const asOf = at('2027-02-01', '12:00');
    await computeAndStoreKpiV2(prisma, '2027-01', { asOf, duty });
    const results = new Map((await readKpiV2Results(prisma, { period: '2027-01', branchId: BRANCH })).map((r) => [r.subjectId, r]));
    const get = (key: string) => results.get(id(key))!;
    const part = (key: string, name: string) => get(key).parts!.find((p) => p.key === name)!;
    check('المهام المشتركة مرة واحدة للفرع، ويوم الإغلاق لا يُحسب', () => {
      // 30 open days x 2 shared tasks, plus the two a colleague covered.
      assert.equal(results.get(BRANCH)!.counts.required, 62);
    });
    check('الموظف: 60% مهامه و40% الفرع وقت شفته', () => {
      for (const key of ['full1', 'full2', 'chosen', 'cook']) {
        const r = get(key);
        assert.deepEqual(r.parts!.map((p) => p.weight), [60, 40]);
        const total = part(key, 'personal').score! * 0.6 + part(key, 'branchOnShift').score! * 0.4;
        assert.ok(Math.abs(r.score! - total) <= 0.1, `${key}: ${r.score} / ${total}`);
      }
      assert.equal(part('full1', 'personal').score, 100);
      assert.ok(get('full2').score! < get('full1').score!);
    });
    check('مساعدة الزميل لا تفيد صاحب المهمة ولا تضره', () =>
      assert.equal(get('full1').counts.required, mine('full1').filter((o) => o.day !== '2027-01-31' && !covered.has(o)).length));
    check('بدون مهام شخصية: غير مكتملة وليست صفرًا', () =>
      assert.deepEqual([get('leave').score, get('leave').preliminaryScore, get('leave').reasonCode], [null, null, 'INCOMPLETE']));
    check('يُقيَّم وغير مسؤول عن التصوير: يبقى خاضعًا للتقييم ونتيجته غير مكتملة', () =>
      assert.deepEqual([get('noPhoto').rated, get('noPhoto').score, get('noPhoto').reasonCode], [true, null, 'INCOMPLETE']));
    check('إيقاف KPI والبارت تايم والمعطّل في الـHR: بدون تقييم', () => {
      for (const key of ['switchedOff', 'part', 'stoppedHr']) assert.deepEqual([get(key).rated, get(key).score], [false, null]);
    });
    check('نوع الدوام غير معروف: غير مكتملة', () => assert.equal(get('unknown').reasonCode, 'INCOMPLETE'));
    check('الحساب المتوقف لا يظهر', () => assert.equal(get('stoppedApp'), undefined));
    check('المدير: جودة الفرع والمهام الإدارية ومتابعة الفريق', () => {
      assert.deepEqual(get('manager').parts!.map((p) => [p.key, p.weight]), [['branchQuality', 50], ['admin', 30], ['teamFollowUp', 20]]);
      assert.equal(part('manager', 'admin').score, 100);
      assert.ok(get('manager').score! > 0);
    });
    const old = await computeAndStoreKpiV2(prisma, '2026-12', { asOf, duty });
    check('لا شيء قبل 1/1/2027', () => assert.deepEqual(old, { results: 0, changed: 0 }));
    const again = await computeAndStoreKpiV2(prisma, '2027-01', { asOf, duty });
    check('إعادة الحساب تعطي نفس النتيجة', () => assert.equal(again.changed, 0));
    const after = await people();
    check('الراتب ونوع العقد والحساب لم تتغير', () => assert.deepEqual(after, before));

    passed.forEach((name) => console.log(`OK  ${name}`));
    for (const r of results.values()) {
      const name = STAFF.find((p) => id(p.key) === r.subjectId)?.name ?? (r.scope === 'branch' ? 'الفرع' : 'المدير');
      console.log(`    ${name}: ${r.score ?? '-'} ${r.reasonCode}${r.parts ? ` ${r.parts.map((p) => `${p.key}=${p.score ?? '-'}`).join(' ')}` : ''}`);
    }
    console.log(`${passed.length} scenarios passed.`);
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
