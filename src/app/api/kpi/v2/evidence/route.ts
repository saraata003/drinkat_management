import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withApiErrors } from '@/lib/api-route-error';
import { canSeeResult, requireKpiV2Access } from '@/lib/kpi-v2-access';
import { isKpiV2Enabled, loadKpiV2Input, parseKpiV2Period, readKpiV2Results } from '@/lib/kpi-v2-data';
import { isBeforeKpiV2Start, KPI_V2_FORMULA_VERSION, taskEvidence } from '@/lib/kpi-v2-engine';

const MAX_ROWS = 300;

/** The tasks behind one branch, shift, station or person: what was asked, who had it and how it ended. */
export const GET = withApiErrors(async function GET(req: NextRequest) {
  const access = await requireKpiV2Access();
  if (!isKpiV2Enabled()) return Response.json({ error: 'KPI v2 is not switched on' }, { status: 503 });
  if (access instanceof Response) return access;
  const params = new URL(req.url).searchParams;
  const period = parseKpiV2Period(params.get('period'));
  const scope = params.get('scope') ?? '';
  const subjectId = params.get('subjectId') ?? '';
  if (!period || isBeforeKpiV2Start(period) || !['branch', 'shift', 'station', 'employee', 'leader'].includes(scope)) {
    return Response.json({ error: 'period, scope and subjectId are required' }, { status: 400 });
  }
  const person = scope === 'employee' || scope === 'leader';
  const [first, second] = subjectId.split(':');
  // A person can work in another branch than their own, so their tasks are looked up in all of them.
  const branchId = person
    ? (await prisma.employee.findUnique({ where: { id: subjectId }, select: { branchId: true } }))?.branchId
    : first;
  // Staff see their branch's score, not who did or missed what in it.
  const colleagues = access.view === 'self' && subjectId !== access.employeeId;
  if (!branchId || colleagues || !canSeeResult(access, { scope, subjectId, branchId })) {
    return Response.json({ error: 'Forbidden' }, { status: 403 });
  }
  // Judged at the moment the shown score was, so the list and the counts agree.
  const [stored] = await readKpiV2Results(prisma, { period, scope, subjectId });
  const asOf = stored ? new Date(stored.dataThrough) : new Date();
  const input = await loadKpiV2Input(prisma, period, person ? { asOf } : { asOf, branchId });
  const rows = taskEvidence(input, person ? 'own' : 'branch').filter((t) =>
    person
      ? t.responsibleEmployeeId === subjectId || t.ownerId === subjectId
      : scope === 'branch' || (scope === 'shift' ? t.shift === second : t.jobGroup === second)
  );
  const [types, employees, transfers] = await Promise.all([
    prisma.photoCheckType.findMany({ select: { code: true, titleAr: true, titleEn: true } }),
    prisma.employee.findMany({ select: { id: true, name: true } }),
    prisma.kpiV2TaskTransfer.findMany({
      where: { day: { gte: input.periodStart, lte: input.periodEnd }, ...(person ? {} : { branchId }) },
      orderBy: { createdAt: 'asc' },
    }),
  ]);
  const title = new Map(types.map((t) => [t.code, t]));
  const name = new Map(employees.map((e) => [e.id, e.name]));
  const moved = new Map(transfers.map((t) => [t.taskOccurrenceId, t]));
  const newest = rows.sort((a, b) => b.windowStartAt.getTime() - a.windowStartAt.getTime()).slice(0, MAX_ROWS);
  return Response.json({
    formulaVersion: KPI_V2_FORMULA_VERSION,
    total: rows.length,
    tasks: newest.map((t) => {
      const transfer = moved.get(t.taskOccurrenceId);
      return {
        id: t.taskOccurrenceId,
        day: t.day,
        shift: t.shift,
        station: t.jobGroup,
        titleAr: title.get(t.typeCode)?.titleAr ?? 'فحص إداري',
        titleEn: title.get(t.typeCode)?.titleEn ?? 'Administrative check',
        owner: name.get(t.ownerId ?? t.responsibleEmployeeId ?? '') ?? null,
        doneBy: name.get(t.performedByEmployeeId ?? '') ?? null,
        onTime: t.onTime,
        review: t.review,
        excludedBecause: t.excludedBecause,
        transfer: transfer ? { from: name.get(transfer.fromEmployeeId) ?? null, reason: transfer.reason } : null,
      };
    }),
  });
});
