import { redirect } from 'next/navigation';
import { KpiResponsibilities } from '@/components/qc-ops/KpiResponsibilities';
import { isKpiV2Enabled } from '@/lib/kpi-v2-data';

export const dynamic = 'force-dynamic';

export default function ResponsibilitiesPage() {
  if (!isKpiV2Enabled()) redirect('/dashboard/kpi');
  return (
    <div className="app-page">
      <KpiResponsibilities />
    </div>
  );
}
