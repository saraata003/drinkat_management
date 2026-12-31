import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withApiErrors } from '@/lib/api-route-error';
import { requireHrIntegrationKey } from '@/lib/hr-kpi-integration';
import { loadLinkedIds, loadStationRefs } from '@/lib/kpi-v2-hrm-client';
import { isKpiV2Enabled, loadKpiV2Input, parseKpiV2Period } from '@/lib/kpi-v2-data';
import { KPI_V2_API_VERSION, isBeforeKpiV2Start, KPI_V2_FORMULA_VERSION, taskEvidence } from '@/lib/kpi-v2-engine';

export const dynamic = 'force-dynamic';

const MAX_PAGE = 1000;

/** The tasks behind one branch month, so any score can be traced to its evidence. Read-only, paged. */
export const GET = withApiErrors(async function GET(req: NextRequest) {
  const refused = requireHrIntegrationKey(req);
  if (refused) return refused;
  if (!isKpiV2Enabled()) {
    return Response.json({ error: 'KPI v2 is not switched on', reasonCode: 'SOURCE_UNAVAILABLE' }, { status: 503 });
  }
  const params = new URL(req.url).searchParams;
  const period = parseKpiV2Period(params.get('period'));
  const branchId = params.get('branchId')?.trim();
  if (!period || !branchId) {
    return Response.json({ error: 'period (YYYY-MM) and branchId are required' }, { status: 400 });
  }
  if (isBeforeKpiV2Start(period)) return Response.json({ error: 'KPI v2 starts in 2027-01' }, { status: 400 });
  const limit = Math.min(MAX_PAGE, Math.max(1, Number(params.get('limit')) || 500));
  const cursor = params.get('cursor') ?? '';

  const [linked, stationRef] = await Promise.all([loadLinkedIds(prisma), loadStationRefs(prisma)]);
  if (!linked.branches.has(branchId)) return Response.json({ error: 'branchId is not linked to the HRM' }, { status: 404 });
  const person = (id: string | null) => (id && linked.employees.has(id) ? id : null);

  const input = await loadKpiV2Input(prisma, period, { branchId });
  const rows = taskEvidence(input).filter((t) => t.taskOccurrenceId > cursor);
  const page = rows.slice(0, limit);
  return Response.json(
    {
      apiVersion: KPI_V2_API_VERSION,
      formulaVersion: KPI_V2_FORMULA_VERSION,
      period,
      branchId,
      dataThrough: input.asOf.toISOString(),
      nextCursor: rows.length > limit ? page[page.length - 1].taskOccurrenceId : null,
      tasks: page.map((t) => ({
        ...t,
        stationRef: stationRef(branchId, t.stationId),
        responsibleEmployeeId: person(t.responsibleEmployeeId),
        performedByEmployeeId: person(t.performedByEmployeeId),
      })),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
});
