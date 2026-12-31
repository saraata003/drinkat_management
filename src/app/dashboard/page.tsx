import { redirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { normalizeUserRole } from '@/lib/formVisibility';
import { prisma } from '@/lib/prisma';
import { isQcReviewerUser } from '@/lib/qc-reviewer';
import { computeAndStoreEmployeeKpi, monthPeriodKey, resolveKpiPeriod } from '@/lib/kpi-compute';
import { isKpiV2Enabled, readKpiV2Results } from '@/lib/kpi-v2-data';
import { DashboardHomeContent } from '@/components/dashboard/DashboardHomeContent';
import { staffLandsOnPhotoChecks } from '@/lib/dashboard-nav-config';

export default async function DashboardHome() {
  const session = await getServerSession(authOptions);
  const role = normalizeUserRole(session?.user?.role);
  const email = session?.user?.email ?? '';
  const userId = (session?.user as { id?: string } | undefined)?.id;

  let displayName = email.includes('@') ? (email.split('@')[0] ?? email) : email;
  let hrKpiReviewer = false;
  let qcHome = role === 'qc';
  let photoSubmissionsOn = false;
  let kpiScore: number | null = null;
  let showKpi = true;
  if (userId) {
    try {
      const row = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          hrKpiReviewer: true,
          employee: {
            select: {
              id: true,
              name: true,
              role: true,
              department: { select: { name: true } },
              photoCheckSetting: { select: { required: true } },
            },
          },
        },
      });
      photoSubmissionsOn = row?.employee?.photoCheckSetting?.required === true;
      const n = row?.employee?.name?.trim();
      if (n) displayName = n;
      hrKpiReviewer = Boolean(row?.hrKpiReviewer);
      if (role !== 'owner' && role !== 'manager') {
        qcHome = isQcReviewerUser(session?.user?.role, row?.employee ?? null);
      }
      if (staffLandsOnPhotoChecks(role, { hrKpiReviewer, qcHome })) {
        redirect('/dashboard/photo');
      }
      if (row?.employee?.id) {
        try {
          if (isKpiV2Enabled()) {
            const [own] = await readKpiV2Results(prisma, { period: monthPeriodKey(), subjectId: row.employee.id });
            kpiScore = own?.score ?? own?.preliminaryScore ?? null;
            // An employee's final score is in the HR system
            showKpi = own?.scope !== 'employee';
          } else {
            const { periodKey } = resolveKpiPeriod('day');
            const explanation = await computeAndStoreEmployeeKpi(prisma, row.employee.id, periodKey);
            kpiScore =
              explanation.individualScorePublished === false
                ? explanation.displayTotal ?? null
                : explanation.total;
          }
        } catch {
          // Home still loads if KPI scoring blips.
        }
      }
    } catch {
      // Transient D1 blip — show email-derived name instead of crashing the home screen.
    }
  }

  if (staffLandsOnPhotoChecks(role, { hrKpiReviewer, qcHome })) {
    redirect('/dashboard/photo');
  }

  return (
    <DashboardHomeContent
      email={email}
      role={role}
      displayName={displayName}
      hrKpiReviewer={hrKpiReviewer}
      qcHome={qcHome}
      photoSubmissionsOn={photoSubmissionsOn}
      kpiScore={kpiScore}
      showKpi={showKpi}
    />
  );
}
