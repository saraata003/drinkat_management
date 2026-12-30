import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { withApiErrors } from '@/lib/api-route-error';
import { requireKpiV2Access, type KpiV2Access } from '@/lib/kpi-v2-access';
import { isKpiV2Enabled, isTestAccount } from '@/lib/kpi-v2-data';
import { STATIONS } from '@/lib/kpi-v2-duty';
import { ammanDay } from '@/lib/kpi-v2-engine';
import { loadDutySnapshot } from '@/lib/kpi-v2-hrm-client';
import { RESPONSIBILITY_SHIFTS } from '@/lib/kpi-v2-responsibility';

const off = () => Response.json({ error: 'KPI v2 is not switched on' }, { status: 503 });
const forbidden = () => Response.json({ error: 'Forbidden' }, { status: 403 });
/** The owner and HR for every branch, a manager for their own. */
const canEdit = (a: KpiV2Access, branchId: string) => a.admin || (a.view === 'branch' && a.branchId === branchId);

/** Who answers for each station, the manager the HRM names, and the latest tasks that changed hands. */
export const GET = withApiErrors(async function GET() {
  const access = await requireKpiV2Access();
  if (!isKpiV2Enabled()) return off();
  if (access instanceof Response) return access;
  if (access.view === 'self') return forbidden();
  const branchId = access.branchId ?? undefined;
  const today = ammanDay(new Date());
  const [branches, employees, profiles, rows, transfers, duty] = await Promise.all([
    prisma.branch.findMany({ where: { id: branchId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.employee.findMany({
      where: { status: { not: 'terminated' }, role: { in: ['staff', 'manager', 'assistant_manager'] } },
      select: {
        id: true,
        name: true,
        role: true,
        branchId: true,
        user: { select: { email: true } },
        photoCheckSetting: { select: { required: true } },
      },
      orderBy: { name: 'asc' },
    }),
    prisma.kpiV2EmployeeAssignment.findMany({ select: { employeeId: true, testAccount: true } }),
    prisma.kpiV2Responsibility.findMany({ where: { branchId } }),
    prisma.kpiV2TaskTransfer.findMany({ where: { branchId }, orderBy: [{ createdAt: 'desc' }, { day: 'desc' }], take: 50 }),
    loadDutySnapshot(prisma, { from: today, to: today }),
  ]);
  const test = new Map(profiles.map((p) => [p.employeeId, p.testAccount]));
  const name = new Map(employees.map((e) => [e.id, e.name]));
  const chosen = new Set(rows.flatMap((r) => [r.primaryEmployeeId, r.substituteEmployeeId].map((id) => `${r.branchId}:${id}`)));
  return Response.json({
    branches: branches.map((b) => {
      const named = duty.responsibilityPeriods.find((p) => p.branchId === b.id && p.from <= today && p.to >= today);
      const here = employees.find((e) => e.branchId === b.id && e.role === 'manager');
      const manager = named ? name.get(named.employeeId) : here?.name;
      return {
        ...b,
        canEdit: canEdit(access, b.id),
        manager: manager ? { name: manager, source: named ? 'hrm' : 'app' } : null,
        rows: rows
          .filter((r) => r.branchId === b.id)
          .map((r) => ({
            station: r.station,
            shift: r.shift,
            primaryEmployeeId: r.primaryEmployeeId,
            substituteEmployeeId: r.substituteEmployeeId,
          })),
        // Somebody can work a station in another branch than their own, so the owner and HR can pick them too.
        people: employees
          .filter((e) => e.role === 'staff' && (e.branchId === b.id || access.admin || chosen.has(`${b.id}:${e.id}`)))
          .filter((e) => !isTestAccount({ name: e.name, email: e.user?.email }, test.get(e.id)))
          .map((e) => ({
            id: e.id,
            name: e.name,
            photos: Boolean(e.photoCheckSetting?.required),
            otherBranch: e.branchId !== b.id,
          })),
      };
    }),
    transfers: transfers.map((t) => ({
      id: t.id,
      day: t.day,
      branchId: t.branchId,
      station: t.station,
      from: name.get(t.fromEmployeeId) ?? '—',
      to: t.toEmployeeId ? name.get(t.toEmployeeId) ?? '—' : null,
      reason: t.reason,
    })),
  });
});

const schema = z.object({
  branchId: z.string().min(1),
  rows: z
    .array(
      z.object({
        station: z.enum(STATIONS),
        shift: z.enum(RESPONSIBILITY_SHIFTS),
        primaryEmployeeId: z.string().min(1),
        substituteEmployeeId: z.string().min(1).nullable(),
      })
    )
    .max(4),
});

/** Replaces the whole table of one branch. Tasks whose window has opened keep their owner. */
export const PUT = withApiErrors(async function PUT(req: NextRequest) {
  const access = await requireKpiV2Access();
  if (!isKpiV2Enabled()) return off();
  if (access instanceof Response) return access;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: 'branchId and rows are required' }, { status: 400 });
  const { branchId, rows } = parsed.data;
  if (!canEdit(access, branchId)) return forbidden();
  const bad = (error: string) => Response.json({ error }, { status: 400 });
  const shifts = new Set(rows.map((r) => r.shift));
  if (shifts.has('all') && shifts.size > 1) return bad('Use the whole day or split shifts, not both');
  if (new Set(rows.map((r) => `${r.station}:${r.shift}`)).size !== rows.length) return bad('Each station and shift once');
  if (rows.some((r) => r.primaryEmployeeId === r.substituteEmployeeId)) return bad('The substitute must be somebody else');
  const ids = [...new Set(rows.flatMap((r) => [r.primaryEmployeeId, r.substituteEmployeeId]).filter((v): v is string => !!v))];
  const [branch, staff, saved] = await Promise.all([
    prisma.branch.findUnique({ where: { id: branchId }, select: { id: true } }),
    prisma.employee.findMany({
      where: { id: { in: ids }, role: 'staff', status: { not: 'terminated' } },
      select: { id: true, branchId: true },
    }),
    prisma.kpiV2Responsibility.findMany({ where: { branchId } }),
  ]);
  if (!branch) return Response.json({ error: 'Branch not found' }, { status: 404 });
  const already = new Set(saved.flatMap((r) => [r.primaryEmployeeId, r.substituteEmployeeId]));
  const allowed = staff.filter((e) => access.admin || e.branchId === branchId || already.has(e.id));
  if (allowed.length !== ids.length) return bad('Only active staff of this branch');
  await prisma.kpiV2Responsibility.deleteMany({ where: { branchId } });
  if (rows.length) {
    await prisma.kpiV2Responsibility.createMany({ data: rows.map((r) => ({ ...r, branchId, updatedById: access.userId })) });
  }
  return Response.json({ ok: true });
});
