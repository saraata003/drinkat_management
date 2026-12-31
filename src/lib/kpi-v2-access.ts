import { prisma } from '@/lib/prisma';
import { requireSession } from '@/lib/session';
import { dataScopeForRole, hasCapability } from '@/lib/permissions';

export type KpiV2Access = {
  userId: string;
  view: 'organization' | 'branch' | 'self';
  employeeId: string | null;
  /** Null for the whole organization. */
  branchId: string | null;
  /** The owner and HR reviewers. */
  admin: boolean;
};

/** Owner, QC and HR see everyone. A manager sees their branch. Staff see themselves and their branch score. */
export async function requireKpiV2Access(): Promise<KpiV2Access | Response> {
  const session = await requireSession();
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { role: true, hrKpiReviewer: true, employee: { select: { id: true, branchId: true } } },
  });
  const forbidden = () => Response.json({ error: 'Forbidden' }, { status: 403 });
  if (!user) return forbidden();
  const admin = Boolean(user.hrKpiReviewer) || hasCapability(user.role, 'kpi:hrReview');
  const all = admin || dataScopeForRole(user.role) === 'organization';
  const branch = !all && hasCapability(user.role, 'kpi:viewBranch');
  if (!all && !branch && !hasCapability(user.role, 'kpi:viewOwn')) return forbidden();
  if (!all && !user.employee) return Response.json({ error: 'No employee profile' }, { status: 400 });
  return {
    userId: session.user.id,
    view: all ? 'organization' : branch ? 'branch' : 'self',
    employeeId: user.employee?.id ?? null,
    branchId: all ? null : user.employee!.branchId,
    admin,
  };
}

export function canSeeResult(access: KpiV2Access, r: { scope: string; subjectId: string; branchId: string }): boolean {
  if (access.view === 'organization') return true;
  if (r.branchId !== access.branchId) return false;
  return access.view === 'branch' || r.scope === 'branch' || r.subjectId === access.employeeId;
}
