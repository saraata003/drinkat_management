import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireHrKpiReviewer } from '@/lib/session';
import { withApiErrors } from '@/lib/api-route-error';
import { isKpiV2Enabled } from '@/lib/kpi-v2-enabled';
import { loadMinimums, minimumsSchema, saveMinimums } from '@/lib/kpi-v2-minimums';

const off = () => Response.json({ error: 'KPI v2 is not switched on' }, { status: 503 });

/** How much evidence each role needs before a score is final. Results follow at the next calculation. */
export const GET = withApiErrors(async function GET() {
  await requireHrKpiReviewer();
  if (!isKpiV2Enabled()) return off();
  return Response.json(await loadMinimums(prisma));
});

export const PUT = withApiErrors(async function PUT(req: NextRequest) {
  const session = await requireHrKpiReviewer();
  if (!isKpiV2Enabled()) return off();
  const parsed = minimumsSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: 'Whole numbers from 1 are required' }, { status: 400 });
  await saveMinimums(prisma, parsed.data, session.user.id);
  return Response.json(parsed.data);
});
