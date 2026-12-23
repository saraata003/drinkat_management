import { isStaffLevelRole } from '@/lib/permissions';
import { normalizeUserRole } from '@/lib/formVisibility';

export type HomeTileLabelKey =
  | 'homeMyTasks'
  | 'homeHrNotes'
  | 'homeTeam'
  | 'homeMyKpi'
  | 'homeBroadcast'
  | 'homeSupport'
  | 'homePhotoReview'
  | 'homePhotoArchive'
  | 'homeMySubmissions'
  | 'homeQcReports'
  | 'homeBranchScore';

export type HomeTile = { href: string; labelKey: HomeTileLabelKey };

const branchScoreTile: HomeTile = { href: '/dashboard/branch-score', labelKey: 'homeBranchScore' };
const mySubmissionsTile: HomeTile = { href: '/dashboard/my-submissions', labelKey: 'homeMySubmissions' };

function withMySubmissionsTile(tiles: HomeTile[], photoSubmissionsOn?: boolean): HomeTile[] {
  if (!photoSubmissionsOn) return tiles;
  if (tiles.some((t) => t.href === mySubmissionsTile.href)) return tiles;
  const next = [...tiles];
  const photoIdx = next.findIndex((t) => t.href === '/dashboard/photo');
  if (photoIdx >= 0) {
    next.splice(photoIdx + 1, 0, mySubmissionsTile);
    return next;
  }
  next.unshift(mySubmissionsTile);
  return next;
}

function withBranchScoreTile(tiles: HomeTile[]): HomeTile[] {
  if (tiles.some((t) => t.href === branchScoreTile.href)) return tiles;
  const next = [...tiles];
  const kpiIdx = next.findIndex((t) => t.href.endsWith('/kpi'));
  if (kpiIdx >= 0) {
    next.splice(kpiIdx, 0, branchScoreTile);
    return next;
  }
  const supportIdx = next.findIndex((t) => t.href.endsWith('/support'));
  if (supportIdx >= 0) {
    next.splice(supportIdx, 0, branchScoreTile);
    return next;
  }
  return [...next, branchScoreTile];
}

const STAFF_TILES: HomeTile[] = [
  { href: '/dashboard/photo', labelKey: 'homeMyTasks' },
  { href: '/dashboard/kpi', labelKey: 'homeMyKpi' },
  { href: '/dashboard/broadcast', labelKey: 'homeBroadcast' },
  { href: '/dashboard/support', labelKey: 'homeSupport' },
];

const HR_TILES: HomeTile[] = [
  { href: '/dashboard/photo', labelKey: 'homeMyTasks' },
  { href: '/dashboard/hr-notes', labelKey: 'homeHrNotes' },
  { href: '/dashboard/hr', labelKey: 'homeTeam' },
  { href: '/dashboard/photo-archive', labelKey: 'homePhotoArchive' },
  { href: '/dashboard/kpi', labelKey: 'homeMyKpi' },
  { href: '/dashboard/broadcast', labelKey: 'homeBroadcast' },
  { href: '/dashboard/support', labelKey: 'homeSupport' },
];

const MANAGER_TILES: HomeTile[] = [
  { href: '/dashboard/photo', labelKey: 'homeMyTasks' },
  { href: '/dashboard/kpi', labelKey: 'homeMyKpi' },
  { href: '/dashboard/qc-reports', labelKey: 'homeQcReports' },
  { href: '/dashboard/support', labelKey: 'homeSupport' },
];

const OWNER_TILES: HomeTile[] = [
  { href: '/dashboard/photo-review', labelKey: 'homePhotoReview' },
  { href: '/dashboard/photo-archive', labelKey: 'homePhotoArchive' },
  { href: '/dashboard/qc-reports', labelKey: 'homeQcReports' },
  { href: '/dashboard/kpi', labelKey: 'homeMyKpi' },
  { href: '/dashboard/support', labelKey: 'homeSupport' },
];

/** Staff home plus QC sidebar destinations. Never includes HR Notes. */
const QC_TILES: HomeTile[] = [
  { href: '/dashboard/photo', labelKey: 'homeMyTasks' },
  { href: '/dashboard/photo-review', labelKey: 'homePhotoReview' },
  { href: '/dashboard/photo-archive', labelKey: 'homePhotoArchive' },
  { href: '/dashboard/kpi', labelKey: 'homeMyKpi' },
  { href: '/dashboard/qc-reports', labelKey: 'homeQcReports' },
  { href: '/dashboard/broadcast', labelKey: 'homeBroadcast' },
  { href: '/dashboard/support', labelKey: 'homeSupport' },
];

export function getDashboardHomeTiles(input: {
  role: string | undefined | null;
  hrKpiReviewer?: boolean;
  qcHome?: boolean;
  photoSubmissionsOn?: boolean;
}): HomeTile[] {
  const role = normalizeUserRole(input.role);
  const qcHome = Boolean(input.qcHome) || role === 'qc';
  const hr = Boolean(input.hrKpiReviewer);
  const photoOn = Boolean(input.photoSubmissionsOn);

  if (qcHome && !hr) return withMySubmissionsTile(withBranchScoreTile(QC_TILES), photoOn);
  if (hr && qcHome) {
    return withMySubmissionsTile(withBranchScoreTile([
      { href: '/dashboard/photo', labelKey: 'homeMyTasks' },
      { href: '/dashboard/hr-notes', labelKey: 'homeHrNotes' },
      { href: '/dashboard/hr', labelKey: 'homeTeam' },
      { href: '/dashboard/photo-review', labelKey: 'homePhotoReview' },
      { href: '/dashboard/photo-archive', labelKey: 'homePhotoArchive' },
      { href: '/dashboard/kpi', labelKey: 'homeMyKpi' },
      { href: '/dashboard/qc-reports', labelKey: 'homeQcReports' },
      { href: '/dashboard/broadcast', labelKey: 'homeBroadcast' },
      { href: '/dashboard/support', labelKey: 'homeSupport' },
    ]), photoOn);
  }
  if (hr) return withMySubmissionsTile(withBranchScoreTile(HR_TILES), photoOn);
  if (role === 'manager') return withMySubmissionsTile(withBranchScoreTile(MANAGER_TILES), photoOn);
  if (role === 'owner') return withMySubmissionsTile(withBranchScoreTile(OWNER_TILES), photoOn);
  if (isStaffLevelRole(role)) return withMySubmissionsTile(withBranchScoreTile(STAFF_TILES), photoOn);
  return withMySubmissionsTile([], photoOn);
}
