import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withApiErrors } from '@/lib/api-route-error';
import { monthPeriodKey } from '@/lib/kpi-compute';
import { canSeeResult, requireKpiV2Access } from '@/lib/kpi-v2-access';
import { isKpiV2Enabled, parseKpiV2Period, readKpiV2Results } from '@/lib/kpi-v2-data';
import { readHrmSync } from '@/lib/kpi-v2-hrm-client';

export const GET = withApiErrors(async function GET(req: NextRequest) {
  const access = await requireKpiV2Access();
  if (!isKpiV2Enabled()) return Response.json({ error: 'KPI v2 is not switched on' }, { status: 503 });
  if (access instanceof Response) return access;
  const raw = new URL(req.url).searchParams.get('period');
  const period = raw ? parseKpiV2Period(raw) : monthPeriodKey();
  if (!period) return Response.json({ error: 'period must be YYYY-MM' }, { status: 400 });

  const all = access.view === 'organization';
  const [stored, branches, employees, sync] = await Promise.all([
    readKpiV2Results(prisma, { period, branchId: access.branchId ?? undefined }),
    prisma.branch.findMany({ select: { id: true, name: true } }),
    prisma.employee.findMany({
      where: all ? {} : { branchId: access.branchId! },
      select: { id: true, name: true },
    }),
    all ? readHrmSync(prisma) : null,
  ]);
  const names = new Map([...branches, ...employees].map((r) => [r.id, r.name]));
  return Response.json({
    period,
    view: access.view,
    admin: access.admin,
    sync,
    results: stored
      .filter((r) => canSeeResult(access, r))
      .map(({ violationList: _named, ...r }) => ({ ...r, name: names.get(r.subjectId) ?? '—', branchName: names.get(r.branchId) ?? '—' })),
  });
});
