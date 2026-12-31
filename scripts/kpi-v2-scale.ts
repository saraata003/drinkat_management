/**
 * One month for 500 invented employees in 20 branches, on a throwaway local database.
 *   DATABASE_URL=file:/tmp/scale.db npx tsx scripts/kpi-v2-scale.ts
 * Adds rows and never removes them: use a copy. It reports time, memory and queries, because a Worker has
 * 128 MB and a limited number of D1 queries a run.
 */
import assert from 'node:assert/strict';
import { PrismaClient, type Prisma } from '@prisma/client';
import { computeAndStoreKpiV2, readKpiV2Results } from '../src/lib/kpi-v2-data';
import type { DutyDay, DutySnapshot } from '../src/lib/kpi-v2-duty';

const BRANCHES = 20;
const STAFF_PER_BRANCH = 24;
const TASKS_PER_STATION_SHIFT = 5;
const DAYS = Array.from({ length: 31 }, (_, i) => `2027-01-${String(i + 1).padStart(2, '0')}`);
const at = (day: string, hm: string) => new Date(`${day}T${hm}:00+03:00`);
const SHIFTS = { morning: ['08:00', '16:00', '13:30'], evening: ['16:00', '23:30', '22:00'] } as const;
const STATIONS = ['barista', 'kitchen'] as const;

async function main() {
  if (!process.env.DATABASE_URL?.startsWith('file:/tmp/')) throw new Error('DATABASE_URL must be a copy in /tmp');
  const prisma = new PrismaClient({ log: [{ emit: 'event', level: 'query' }] });
  let queries = 0;
  prisma.$on('query', () => (queries += 1));
  const insert = async <T>(rows: T[], run: (chunk: T[]) => Promise<unknown>) => {
    for (let i = 0; i < rows.length; i += 2000) await run(rows.slice(i, i + 2000));
  };

  const employees = [];
  const schedules: Prisma.PhotoCheckScheduleCreateManyInput[] = [];
  const tasks: Prisma.PhotoCheckTaskCreateManyInput[] = [];
  const submissions: Prisma.PhotoCheckSubmissionCreateManyInput[] = [];
  const rules: Prisma.KpiV2ResponsibilityCreateManyInput[] = [];
  const notes = [];
  const employeeDays: DutyDay[] = [];
  const branches = Array.from({ length: BRANCHES }, (_, i) => ({ id: `scale-b${i}`, name: `Scale ${i}` }));
  const type = Object.fromEntries(
    await Promise.all(
      STATIONS.map(async (groupKey) => {
        const code = `scale_${groupKey}`;
        return [groupKey, (await prisma.photoCheckType.create({ data: { code, groupKey, titleEn: code, titleAr: code } })).id];
      })
    )
  ) as Record<string, string>;
  for (const b of branches) {
    employees.push({ id: `${b.id}-m`, name: `Manager ${b.id}`, role: 'manager', branchId: b.id, salaryAmount: 1 });
    for (let n = 0; n < STAFF_PER_BRANCH; n += 1) {
      const id = `${b.id}-e${n}`;
      const shift = n % 2 ? 'evening' : 'morning';
      const station = STATIONS[Math.floor(n / 2) % 2];
      employees.push({ id, name: `Person ${id}`, role: 'staff', branchId: b.id, salaryAmount: 1 });
      for (const day of DAYS) {
        employeeDays.push({
          employeeId: id,
          day,
          status: 'working',
          branchId: b.id,
          jobGroup: station,
          shiftStartAt: at(day, SHIFTS[shift][0]),
          shiftEndAt: at(day, SHIFTS[shift][1]),
        });
      }
      for (let i = 0; i < 3; i += 1) notes.push({ employeeId: id, reviewerId: 'scale-hr', score: 8, reason: 'x', createdAt: at(DAYS[i], '12:00') });
    }
    STATIONS.forEach((station, s) =>
      (['morning', 'evening'] as const).forEach((shift, h) => {
        const primary = `${b.id}-e${s * 2 + h}`;
        const substitute = `${b.id}-e${s * 2 + h + 4}`;
        rules.push({ branchId: b.id, station, shift, primaryEmployeeId: primary, substituteEmployeeId: substitute, updatedById: 'scale' });
        for (let k = 0; k < TASKS_PER_STATION_SHIFT; k += 1) {
          const scheduleId = `${b.id}-${station}-${shift}-${k}`;
          schedules.push({ id: scheduleId, typeId: type[station], branchId: b.id, slotKey: shift, slotLabelEn: shift, slotLabelAr: shift, active: false });
          DAYS.forEach((day, d) => {
            for (const who of [primary, substitute]) {
              const done = who === primary && (d + k) % 9 !== 0;
              const id = `${scheduleId}-${day}-${who}`;
              tasks.push({
                id,
                scheduleId,
                typeId: type[station],
                assigneeEmployeeId: who,
                branchId: b.id,
                periodKey: day,
                slotKey: shift,
                windowStartAt: at(day, SHIFTS[shift][0]),
                dueAt: at(day, SHIFTS[shift][2]),
                status: 'scheduled',
              });
              if (done) submissions.push({ id: `${id}-s`, taskId: id, employeeId: who, branchId: b.id, typeId: type[station], uploadPath: 'x', status: 'approved', submittedAt: new Date(at(day, SHIFTS[shift][0]).getTime() + 3_600_000) });
            }
          });
        }
      })
    );
  }
  await prisma.branch.createMany({ data: branches });
  await prisma.user.create({ data: { id: 'scale-hr', email: 'scale@invalid.local', passwordHash: '!', role: 'qc' } });
  await prisma.employee.createMany({ data: employees });
  await prisma.photoCheckEmployeeSetting.createMany({ data: employees.map((e) => ({ employeeId: e.id, required: true, updatedById: 'scale' })) });
  await prisma.photoCheckSchedule.createMany({ data: schedules });
  await insert(tasks, (data) => prisma.photoCheckTask.createMany({ data }));
  await prisma.kpiV2Responsibility.createMany({ data: rules });
  await prisma.hrNote.createMany({ data: notes });

  const duty: DutySnapshot = {
    state: 'linked',
    people: employees.map((e) => ({ employeeId: e.id, employmentType: 'full_time', active: true })),
    employeeDays,
    branchDays: branches.flatMap((b) => DAYS.map((day) => ({ branchId: b.id, day, open: true }))),
    responsibilityPeriods: branches.map((b) => ({ branchId: b.id, employeeId: `${b.id}-m`, from: '2027-01-01', to: '2027-12-31' })),
  };
  const measure = async (name: string, asOf: Date) => {
    queries = 0;
    let peak = 0;
    const base = process.memoryUsage().heapUsed;
    const watch = setInterval(() => (peak = Math.max(peak, process.memoryUsage().heapUsed - base)), 20);
    const cpu = process.cpuUsage();
    const started = performance.now();
    const out = await computeAndStoreKpiV2(prisma, '2027-01', { asOf, duty });
    const seconds = (performance.now() - started) / 1000;
    clearInterval(watch);
    const used = process.cpuUsage(cpu);
    console.log(
      `${name}: ${seconds.toFixed(1)} s, cpu ${((used.user + used.system) / 1e6).toFixed(1)} s, heap +${Math.round(peak / 1048576)} MB, ${queries} queries, ${out.results} results, ${out.changed} changed`
    );
  };
  console.log(`${employees.length} employees, ${branches.length} branches, ${tasks.length / 2} tasks`);
  await measure('before the month (sharing out)', at('2026-12-31', '22:00'));
  await insert(submissions, (data) => prisma.photoCheckSubmission.createMany({ data }));
  for (let i = 0; i < submissions.length; i += 900) {
    await prisma.photoCheckTask.updateMany({ where: { id: { in: submissions.slice(i, i + 900).map((s) => s.taskId!) } }, data: { status: 'completed' } });
  }
  await measure('after the month (final scores)', at('2027-02-01', '12:00'));
  await measure('again, nothing changed', at('2027-02-01', '13:00'));

  const results = await readKpiV2Results(prisma, { period: '2027-01' });
  const mine = results.filter((r) => r.subjectId.startsWith('scale-'));
  assert.equal(mine.filter((r) => r.scope === 'employee').length, BRANCHES * STAFF_PER_BRANCH);
  for (let i = 0; i < BRANCHES; i += 1) {
    const branch = mine.find((r) => r.subjectId === `scale-b${i}`)!;
    assert.equal(branch.counts.required, TASKS_PER_STATION_SHIFT * 4 * 31, 'each task once');
    const own = mine.filter((r) => r.scope === 'employee' && r.branchId === `scale-b${i}`).reduce((n, r) => n + r.counts.required, 0);
    assert.equal(own, branch.counts.required, 'each task has one owner');
  }
  assert.equal(mine.filter((r) => r.scope === 'employee' && r.parts?.every((p) => p.score != null)).length, BRANCHES * 4);
  console.log('OK');
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
