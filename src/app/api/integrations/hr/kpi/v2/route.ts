import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withApiErrors } from '@/lib/api-route-error';
import { requireHrIntegrationKey } from '@/lib/hr-kpi-integration';
import { kpiDisplayedTotal } from '@/lib/kpi-rank';
import { KPI_STORE_MODE, parseStoredKpiExplanation, photoPeriodKeysForKpi } from '@/lib/kpi-compute';
import { isKpiV2Enabled, parseKpiV2Period, readKpiV2Results } from '@/lib/kpi-v2-data';
import { loadLinkedIds } from '@/lib/kpi-v2-hrm-client';
import { buildHrKpiV2Feed } from '@/lib/kpi-v2-hrm-feed';

export const dynamic = 'force-dynamic';

/** Read-only v2 feed: latest stored results per branch, employee and leader. See docs/KPI_V2.md. */
export const GET = withApiErrors(async function GET(req: NextRequest) {
  const refused = requireHrIntegrationKey(req);
  if (refused) return refused;
  if (!isKpiV2Enabled()) {
    return Response.json({ error: 'KPI v2 is not switched on', reasonCode: 'SOURCE_UNAVAILABLE' }, { status: 503 });
  }
  const params = new URL(req.url).searchParams;
  const period = parseKpiV2Period(params.get('period'));
  if (!period) return Response.json({ error: 'period is required: YYYY-MM' }, { status: 400 });
  const [results, branches, employees, legacy, linked] = await Promise.all([
    readKpiV2Results(prisma, { period, branchId: params.get('branchId')?.trim() || undefined }),
    prisma.branch.findMany({ select: { id: true, name: true } }),
    prisma.employee.findMany({ select: { id: true, name: true, role: true, status: true } }),
    prisma.kpiPeriodScore.findMany({
      where: { periodKey: period, mode: KPI_STORE_MODE },
      select: { employeeId: true, total: true, explanationJson: true },
    }),
    loadLinkedIds(prisma),
  ]);
  const days = photoPeriodKeysForKpi(period);
  return Response.json(
    buildHrKpiV2Feed({
      period,
      periodStart: days[0],
      periodEnd: days[days.length - 1],
      generatedAt: new Date(),
      results,
      branches,
      employees,
      linked,
      legacy: new Map(
        legacy.map((s) => {
          const explanation = parseStoredKpiExplanation(s.explanationJson, s.total);
          return [s.employeeId, explanation ? kpiDisplayedTotal(explanation) : null];
        })
      ),
    }),
    { headers: { 'Cache-Control': 'no-store' } }
  );
});
