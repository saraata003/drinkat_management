import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { withApiErrors } from '@/lib/api-route-error';
import { parseHrKpiPeriod, requireHrIntegrationKey, toHrKpiRecord } from '@/lib/hr-kpi-integration';
import { isKpiV2Enabled } from '@/lib/kpi-v2-data';
import { loadLinkedIds } from '@/lib/kpi-v2-hrm-client';
import { KPI_ROSTER_ROLES, KPI_STORE_MODE } from '@/lib/kpi-compute';

export const dynamic = 'force-dynamic';

/**
 * Read-only KPI feed for the external HR system. See docs/HR_KPI_API.md.
 * Returns stored scores only: it never calculates, writes, or exposes salary, contact or documents.
 */
export const GET = withApiErrors(async function GET(req: NextRequest) {
  const refused = requireHrIntegrationKey(req);
  if (refused) return refused;

  const params = new URL(req.url).searchParams;
  const period = parseHrKpiPeriod(params.get('period'));
  if (!period) {
    return Response.json(
      { error: 'period is required: YYYY-MM (month), YYYY-Www (week) or YYYY-MM-DD (day)' },
      { status: 400 }
    );
  }
  // One source for each month: from 2027 on, v2 alone once it is on.
  if (isKpiV2Enabled() && period.periodKey >= '2027') {
    return Response.json({ error: 'From 2027-01 read /api/integrations/hr/kpi/v2' }, { status: 409 });
  }
  const employeeId = params.get('employeeId')?.trim() || undefined;
  const branchId = params.get('branchId')?.trim() || undefined;
  const { range, periodKey } = period;
  const scoreWhere = { periodKey, mode: KPI_STORE_MODE };

  // With v2 on, only people linked to the HRM leave here too.
  const linked = isKpiV2Enabled() ? await loadLinkedIds(prisma) : null;

  const [found, scores, reviews] = await Promise.all([
    prisma.employee.findMany({
      where: {
        id: employeeId,
        branchId,
        role: { in: [...KPI_ROSTER_ROLES] },
        // People who have left still appear in the periods they were scored in.
        OR: [{ status: { not: 'terminated' } }, { kpiPeriodScores: { some: scoreWhere } }],
      },
      select: {
        id: true,
        name: true,
        role: true,
        status: true,
        branch: { select: { id: true, name: true } },
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
    prisma.kpiPeriodScore.findMany({
      where: { ...scoreWhere, employeeId },
      select: { employeeId: true, total: true, explanationJson: true },
    }),
    prisma.kpiHrReview.findMany({
      where: { ...scoreWhere, employeeId },
      select: { employeeId: true, status: true, reviewedAt: true },
    }),
  ]);
  const employees = linked ? found.filter((e) => linked.employees.has(e.id)) : found;
  const scoreById = new Map(scores.map((s) => [s.employeeId, s]));
  const reviewById = new Map(reviews.map((r) => [r.employeeId, r]));

  return Response.json(
    {
      apiVersion: 1,
      generatedAt: new Date().toISOString(),
      period: periodKey,
      range,
      timeZone: 'Asia/Amman',
      purpose: 'operational_hr_review_only',
      // Ratings come from v2 from 1/1/2027. These scores are for display and comparison.
      use: 'display_and_comparison_only',
      employmentDecisionUse: false,
      count: employees.length,
      employees: employees.map((e) => toHrKpiRecord(e, scoreById.get(e.id), reviewById.get(e.id))),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
});
