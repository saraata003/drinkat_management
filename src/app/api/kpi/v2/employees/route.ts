import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireHrKpiReviewer } from '@/lib/session';
import { withApiErrors } from '@/lib/api-route-error';
import { KPI_ROSTER_ROLES } from '@/lib/kpi-compute';
import { isKpiV2Enabled, resolveKpiSwitch } from '@/lib/kpi-v2-data';
import { ammanDay } from '@/lib/kpi-v2-engine';
import { loadDutySnapshot } from '@/lib/kpi-v2-hrm-client';

const off = () => Response.json({ error: 'KPI v2 is not switched on' }, { status: 503 });

/** Who has a KPI, and whether that was chosen here or comes from the HRM. */
export const GET = withApiErrors(async function GET() {
  await requireHrKpiReviewer();
  if (!isKpiV2Enabled()) return off();
  const today = ammanDay(new Date());
  const [rows, settings, duty] = await Promise.all([
    prisma.employee.findMany({
      where: { status: { not: 'terminated' }, role: { in: [...KPI_ROSTER_ROLES] } },
      select: {
        id: true,
        name: true,
        role: true,
        branch: { select: { name: true } },
        photoCheckSetting: { select: { required: true } },
      },
      orderBy: [{ branch: { name: 'asc' } }, { name: 'asc' }],
    }),
    prisma.kpiV2EmployeeSetting.findMany({ select: { employeeId: true, enabled: true } }),
    loadDutySnapshot(prisma, { from: today, to: today }),
  ]);
  const state = resolveKpiSwitch(rows, settings, duty.people);
  const chosen = new Set(settings.map((s) => s.employeeId));
  return Response.json({
    employees: rows.map((e) => ({
      id: e.id,
      name: e.name,
      role: e.role,
      branchName: e.branch.name,
      kpi: state.get(e.id),
      source: chosen.has(e.id) ? 'manual' : 'hrm',
      photoTasks: Boolean(e.photoCheckSetting?.required),
    })),
  });
});

const schema = z.object({ employeeId: z.string().min(1), enabled: z.boolean().nullable() });

/** true or false sets it here, null hands it back to the HRM. Touches nothing else about the person. */
export const PUT = withApiErrors(async function PUT(req: NextRequest) {
  const session = await requireHrKpiReviewer();
  if (!isKpiV2Enabled()) return off();
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: 'employeeId and enabled are required' }, { status: 400 });
  const { employeeId, enabled } = parsed.data;
  const employee = await prisma.employee.findUnique({ where: { id: employeeId }, select: { status: true } });
  if (!employee || employee.status === 'terminated') return Response.json({ error: 'Employee not found' }, { status: 404 });
  if (enabled === null) await prisma.kpiV2EmployeeSetting.deleteMany({ where: { employeeId } });
  else {
    const data = { enabled, updatedById: session.user.id };
    await prisma.kpiV2EmployeeSetting.upsert({ where: { employeeId }, create: { employeeId, ...data }, update: data });
  }
  return Response.json({ ok: true });
});
