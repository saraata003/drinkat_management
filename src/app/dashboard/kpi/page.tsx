import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { hasCapability } from '@/lib/permissions';
import { KpiPanel } from '@/components/qc-ops/KpiPanel';
import { KpiV2Panel } from '@/components/qc-ops/KpiV2Panel';
import { isKpiV2Enabled } from '@/lib/kpi-v2-data';

export const dynamic = 'force-dynamic';

export default async function KpiPage() {
  const session = await getServerSession(authOptions);
  let roster = hasCapability(session?.user?.role, 'kpi:viewBranch');
  if (!roster && session?.user?.id) {
    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { hrKpiReviewer: true },
    });
    roster = Boolean(user?.hrKpiReviewer);
  }
  return (
    <div className="app-page">
      {isKpiV2Enabled() ? <KpiV2Panel legacy={<KpiPanel roster={roster} />} /> : <KpiPanel roster={roster} />}
    </div>
  );
}
