import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withApiErrors } from '@/lib/api-route-error';
import { requireHrIntegrationKey } from '@/lib/hr-kpi-integration';
import { isKpiV2Enabled, parseKpiV2Period, readKpiV2Results } from '@/lib/kpi-v2-data';
import { KPI_V2_API_VERSION, KPI_V2_FORMULA_VERSION } from '@/lib/kpi-v2-engine';

export const dynamic = 'force-dynamic';

const SCOPES = ['branch', 'employee', 'leader'];

/** Read-only v2 feed: latest stored revision per branch, employee and leader. See docs/KPI_V2.md. */
export const GET = withApiErrors(async function GET(req: NextRequest) {
  const refused = requireHrIntegrationKey(req);
  if (refused) return refused;
  if (!isKpiV2Enabled()) {
    return Response.json({ error: 'KPI v2 is not switched on', reasonCode: 'SOURCE_UNAVAILABLE' }, { status: 503 });
  }
  const params = new URL(req.url).searchParams;
  const period = parseKpiV2Period(params.get('period'));
  if (!period) return Response.json({ error: 'period is required: YYYY-MM' }, { status: 400 });
  const scope = params.get('scope')?.trim() || undefined;
  if (scope && !SCOPES.includes(scope)) {
    return Response.json({ error: 'scope must be branch, employee or leader' }, { status: 400 });
  }
  const results = await readKpiV2Results(prisma, {
    period,
    scope,
    branchId: params.get('branchId')?.trim() || undefined,
    subjectId: params.get('subjectId')?.trim() || undefined,
  });
  const [branches, employees] = await Promise.all([
    prisma.branch.findMany({ select: { id: true, name: true } }),
    prisma.employee.findMany({ select: { id: true, name: true } }),
  ]);
  const names = new Map([...branches, ...employees].map((r) => [r.id, r.name]));
  return Response.json(
    {
      apiVersion: KPI_V2_API_VERSION,
      formulaVersion: KPI_V2_FORMULA_VERSION,
      period,
      timeZone: 'Asia/Amman',
      employmentDecisionUse: false,
      count: results.length,
      results: results.map((r) => ({ apiVersion: KPI_V2_API_VERSION, name: names.get(r.subjectId) ?? null, ...r })),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
});
