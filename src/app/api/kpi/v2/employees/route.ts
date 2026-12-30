import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireHrKpiReviewer } from '@/lib/session';
import { STATIONS, SHIFTS, type ShiftKey } from '@/lib/kpi-v2-duty';
import { normalizeUserRole } from '@/lib/permissions';
import { withApiErrors } from '@/lib/api-route-error';
import { KPI_ROSTER_ROLES } from '@/lib/kpi-compute';
import { isKpiV2Enabled, resolveKpiSwitch } from '@/lib/kpi-v2-data';
import { ammanDay, isLeaderRole } from '@/lib/kpi-v2-engine';
import { loadDutySnapshot } from '@/lib/kpi-v2-hrm-client';

const off = () => Response.json({ error: 'KPI v2 is not switched on' }, { status: 503 });

/** Three separate settings per person: rated or not, takes photos or not, and which station and shift. */
export const GET = withApiErrors(async function GET() {
  const session = await requireHrKpiReviewer();
  if (!isKpiV2Enabled()) return off();
  const today = ammanDay(new Date());
  const [rows, settings, assignments, duty, me] = await Promise.all([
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
    prisma.kpiV2EmployeeAssignment.findMany(),
    loadDutySnapshot(prisma, { from: today, to: today }),
    prisma.user.findUnique({ where: { id: session.user.id }, select: { photoOpsAdmin: true } }),
  ]);
  const state = resolveKpiSwitch(rows, settings, duty.people);
  const chosen = new Set(settings.map((s) => s.employeeId));
  const placed = new Map(assignments.map((a) => [a.employeeId, a]));
  return Response.json({
    canEditPhotos: normalizeUserRole(session.user.role) === 'owner' || me?.photoOpsAdmin === true,
    employees: rows.map((e) => ({
      id: e.id,
      name: e.name,
      role: e.role,
      branchName: e.branch.name,
      kpi: state.get(e.id),
      source: chosen.has(e.id) ? 'manual' : 'hrm',
      photoTasks: Boolean(e.photoCheckSetting?.required),
      leader: isLeaderRole(e.role),
      station: placed.get(e.id)?.station ?? null,
      shift: placed.get(e.id)?.shift ?? null,
    })),
  });
});

const schema = z
  .object({
    employeeId: z.string().min(1),
    enabled: z.boolean().nullable().optional(),
    station: z.enum(STATIONS).nullable().optional(),
    shift: z.enum(Object.keys(SHIFTS) as [ShiftKey, ...ShiftKey[]]).nullable().optional(),
  })
  .refine((b) => b.enabled !== undefined || b.station !== undefined || b.shift !== undefined);

/**
 * Changes only the settings that are sent; null hands one back to the HRM. Photo tasks have their own
 * switch at /api/photo-ops/employees. Never touches the contract or the account.
 */
export const PUT = withApiErrors(async function PUT(req: NextRequest) {
  const session = await requireHrKpiReviewer();
  if (!isKpiV2Enabled()) return off();
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: 'employeeId and a valid setting are required' }, { status: 400 });
  const { employeeId, enabled, station, shift } = parsed.data;
  const updatedById = session.user.id;
  const employee = await prisma.employee.findUnique({ where: { id: employeeId }, select: { status: true } });
  if (!employee || employee.status === 'terminated') return Response.json({ error: 'Employee not found' }, { status: 404 });
  if (enabled === null) await prisma.kpiV2EmployeeSetting.deleteMany({ where: { employeeId } });
  else if (enabled !== undefined) {
    const data = { enabled, updatedById };
    await prisma.kpiV2EmployeeSetting.upsert({ where: { employeeId }, create: { employeeId, ...data }, update: data });
  }
  if (station !== undefined || shift !== undefined) {
    const data = { station, shift, updatedById };
    await prisma.kpiV2EmployeeAssignment.upsert({ where: { employeeId }, create: { employeeId, ...data }, update: data });
  }
  return Response.json({ ok: true });
});
