import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireSession } from '@/lib/session';
import { withApiErrors } from '@/lib/api-route-error';
import { dataScopeForRole, hasCapability } from '@/lib/permissions';
import { monthPeriodKey } from '@/lib/kpi-compute';
import { isKpiV2Enabled, parseKpiV2Period, readKpiV2Results } from '@/lib/kpi-v2-data';

/** Owner, QC and HR see everyone. A manager sees their branch. Staff see themselves and their branch score. */
export const GET = withApiErrors(async function GET(req: NextRequest) {
  const session = await requireSession();
  if (!isKpiV2Enabled()) return Response.json({ error: 'KPI v2 is not switched on' }, { status: 503 });
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { role: true, hrKpiReviewer: true, employee: { select: { id: true, branchId: true } } },
  });
  if (!user) return Response.json({ error: 'Forbidden' }, { status: 403 });
  const all = Boolean(user.hrKpiReviewer) || dataScopeForRole(user.role) === 'organization';
  const wholeBranch = !all && hasCapability(user.role, 'kpi:viewBranch');
  if (!all && !wholeBranch && !hasCapability(user.role, 'kpi:viewOwn')) {
    return Response.json({ error: 'Forbidden' }, { status: 403 });
  }
  if (!all && !user.employee) return Response.json({ error: 'No employee profile' }, { status: 400 });

  const raw = new URL(req.url).searchParams.get('period');
  const period = raw ? parseKpiV2Period(raw) : monthPeriodKey();
  if (!period) return Response.json({ error: 'period must be YYYY-MM' }, { status: 400 });

  let results = await readKpiV2Results(prisma, { period, branchId: all ? undefined : user.employee!.branchId });
  if (!all && !wholeBranch) {
    results = results.filter((r) => r.scope === 'branch' || r.subjectId === user.employee!.id);
  }
  const [branches, employees] = await Promise.all([
    prisma.branch.findMany({ select: { id: true, name: true } }),
    prisma.employee.findMany({
      where: all ? {} : { branchId: user.employee!.branchId },
      select: { id: true, name: true },
    }),
  ]);
  const names = new Map([...branches, ...employees].map((r) => [r.id, r.name]));
  return Response.json({
    period,
    view: all ? 'organization' : wholeBranch ? 'branch' : 'self',
    results: results.map((r) => ({
      ...r,
      name: names.get(r.subjectId) ?? '—',
      branchName: names.get(r.branchId) ?? '—',
    })),
  });
});
