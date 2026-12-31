import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireHrKpiReviewer } from '@/lib/session';
import { STATIONS } from '@/lib/kpi-v2-duty';
import { normalizeUserRole } from '@/lib/permissions';
import { withApiErrors } from '@/lib/api-route-error';
import { KPI_ROSTER_ROLES } from '@/lib/kpi-compute';
import { isKpiV2Enabled, isTestAccount, knownStations, resolveKpiSwitch } from '@/lib/kpi-v2-data';
import { ammanDay, isLeaderRole } from '@/lib/kpi-v2-engine';
import { loadDutySnapshot } from '@/lib/kpi-v2-hrm-client';

const off = () => Response.json({ error: 'KPI v2 is not switched on' }, { status: 503 });

/** Separate settings per person: test account or not, rated or not, takes photos or not, and which station. */
export const GET = withApiErrors(async function GET() {
  const session = await requireHrKpiReviewer();
  if (!isKpiV2Enabled()) return off();
  const today = ammanDay(new Date());
  const [rows, settings, assignments, responsibilities, duty, me] = await Promise.all([
    prisma.employee.findMany({
      where: { status: { not: 'terminated' }, role: { in: [...KPI_ROSTER_ROLES] } },
      select: {
        id: true,
        name: true,
        role: true,
        user: { select: { email: true } },
        branch: { select: { name: true } },
        photoCheckSetting: { select: { required: true } },
      },
      orderBy: [{ branch: { name: 'asc' } }, { name: 'asc' }],
    }),
    prisma.kpiV2EmployeeSetting.findMany({ select: { employeeId: true, enabled: true } }),
    prisma.kpiV2EmployeeAssignment.findMany(),
    prisma.kpiV2Responsibility.findMany(),
    loadDutySnapshot(prisma, { from: today, to: today }),
    prisma.user.findUnique({ where: { id: session.user.id }, select: { photoOpsAdmin: true } }),
  ]);
  const state = resolveKpiSwitch(rows, settings, duty.people);
  const jobTitle = new Map(duty.people.map((p) => [p.employeeId, p.jobTitle ?? null]));
  const chosen = new Set(settings.map((s) => s.employeeId));
  const placed = new Map(assignments.map((a) => [a.employeeId, a]));
  const stations = knownStations(assignments, responsibilities);
  return Response.json({
    canEditPhotos: normalizeUserRole(session.user.role) === 'owner' || me?.photoOpsAdmin === true,
    employees: rows.map((e) => ({
      id: e.id,
      name: e.name,
      role: e.role,
      branchName: e.branch.name,
      kpi: state.get(e.id),
      source: chosen.has(e.id) ? 'manual' : 'hrm',
      jobTitle: jobTitle.get(e.id) ?? null,
      photoTasks: Boolean(e.photoCheckSetting?.required),
      leader: isLeaderRole(e.role),
      station: placed.get(e.id)?.station ?? null,
      /** From the responsibilities page when nobody chose one here. */
      effectiveStation: stations.get(e.id) ?? null,
      testAccount: isTestAccount({ name: e.name, email: e.user?.email }, placed.get(e.id)?.testAccount),
    })),
  });
});

const schema = z
  .object({
    employeeId: z.string().min(1),
    enabled: z.boolean().nullable().optional(),
    station: z.enum(STATIONS).nullable().optional(),
    testAccount: z.boolean().optional(),
  })
  .refine((b) => b.enabled !== undefined || b.station !== undefined || b.testAccount !== undefined);

/**
 * Changes only the settings that are sent; null hands one back to the HRM. Photo tasks have their own
 * switch at /api/photo-ops/employees. Never touches the contract or the account.
 */
export const PUT = withApiErrors(async function PUT(req: NextRequest) {
  const session = await requireHrKpiReviewer();
  if (!isKpiV2Enabled()) return off();
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: 'employeeId and a valid setting are required' }, { status: 400 });
  const { employeeId, enabled, station, testAccount } = parsed.data;
  const updatedById = session.user.id;
  const employee = await prisma.employee.findUnique({ where: { id: employeeId }, select: { status: true } });
  if (!employee || employee.status === 'terminated') return Response.json({ error: 'Employee not found' }, { status: 404 });
  if (enabled === null) await prisma.kpiV2EmployeeSetting.deleteMany({ where: { employeeId } });
  else if (enabled !== undefined) {
    const data = { enabled, updatedById };
    await prisma.kpiV2EmployeeSetting.upsert({ where: { employeeId }, create: { employeeId, ...data }, update: data });
  }
  if (station !== undefined || testAccount !== undefined) {
    const data = { station, testAccount, updatedById };
    await prisma.kpiV2EmployeeAssignment.upsert({ where: { employeeId }, create: { employeeId, ...data }, update: data });
  }
  return Response.json({ ok: true });
});
