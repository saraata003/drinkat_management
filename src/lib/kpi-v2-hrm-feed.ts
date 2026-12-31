import { KPI_V2_API_VERSION, KPI_V2_CALIBRATION, KPI_V2_FORMULA_VERSION, KPI_V2_HRM_WEIGHT, type KpiPartKey, type KpiV2Evaluation } from '@/lib/kpi-v2-engine';
import type { StoredKpiV2 } from '@/lib/kpi-v2-data';
import type { LinkedIds } from '@/lib/kpi-v2-hrm-client';

/** Stored v2 results in the shape the HRM reads. Pure: nothing is calculated again here. */

export const LEGACY_FORMULA_VERSION = 'legacy-v1';

type Rated = Pick<KpiV2Evaluation, 'score' | 'preliminaryScore' | 'reasonCode' | 'counts' | 'evidenceCoverage'> &
  Partial<Pick<KpiV2Evaluation, 'gaps' | 'evidenceQuality' | 'violations'>>;

/** published: final `score`. provisional: only `preliminaryScore`, keep out of averages. */
export const scoreStatusOf = (r: Pick<Rated, 'score' | 'preliminaryScore'>) =>
  r.score != null ? 'published' : r.preliminaryScore != null ? 'provisional' : 'not_rated';

/** 0-100: the weakest of the three parts, so one missing source cannot hide behind the others. */
export function coveragePercent(c: Rated['evidenceCoverage']): number {
  const parts = [c.formulaWeight, c.qcReviewed, c.dutyKnown].filter((n): n is number => n != null);
  return parts.length ? Math.round(Math.min(...parts) * 100) : 0;
}

function quality(r: Rated) {
  return {
    score: r.score,
    status: scoreStatusOf(r),
    reasonCode: r.reasonCode,
    insufficientData: r.gaps ?? [],
    preliminaryScore: r.preliminaryScore,
    evidenceCoverage: coveragePercent(r.evidenceCoverage),
    required: r.counts.required,
    done: r.counts.completed,
    reviewed: r.counts.reviewed,
    awaitingReview: r.counts.pendingQc,
    late: r.counts.completedLate,
    missed: r.counts.missed,
    notDueYet: r.counts.notDueYet,
    /** Nothing was asked: leave, day off, closed. Not missing data. */
    notApplicable: r.counts.notApplicable,
    /** The HRM had not said who was on duty. */
    missingDutyData: r.counts.dutyUnknown,
    /** Sent on time. Judged by when it was sent, never by when QC reviewed it. */
    timeliness: {
      score: r.counts.required ? Math.round((r.counts.completedOnTime / r.counts.required) * 1000) / 10 : null,
      onTime: r.counts.completedOnTime,
      late: r.counts.completedLate,
      missed: r.counts.missed,
    },
    /** QC's decisions on what was sent. What waits for a review is in neither score. */
    evidence: {
      score: r.evidenceQuality ?? null,
      approved: r.counts.approved,
      rejected: r.counts.rejected,
      awaitingReview: r.counts.pendingQc,
    },
    violations: r.violations ?? null,
  };
}

/** Names of a person's parts in `quality` and `weights`. */
const PART_NAMES: Record<KpiPartKey, string> = {
  ownTasks: 'personal',
  stationQuality: 'station',
  branchQuality: 'branchQuality',
  teamFollowUp: 'teamFollowUp',
  correctiveActions: 'correctiveActions',
};

/** Whether what QC supplies is final. A person's own `score` is always null: the HRM makes it. */
const readiness = (r: StoredKpiV2) =>
  !r.rated || !r.parts
    ? 'not_rated'
    : r.reasonCode === 'OK'
      ? 'published'
      : r.parts.some((p) => p.score != null || p.preliminaryScore != null)
        ? 'provisional'
        : 'not_rated';

/**
 * Percent of the final score each part has this month. A manager with too few violations to judge has 0 there and
 * the other two share it, so the HRM only multiplies and adds.
 */
function weightsOf(parts: NonNullable<StoredKpiV2['parts']>) {
  const all = parts.reduce((sum, p) => sum + p.weight, 0);
  const counted = parts.reduce((sum, p) => sum + (p.counted ? p.weight : 0), 0);
  return Object.fromEntries(parts.map((p) => [PART_NAMES[p.key], p.counted ? (p.weight * all) / counted : 0]));
}

const partOf = (r: StoredKpiV2, key: KpiPartKey) => r.parts?.find((p) => p.key === key);
const partQuality = (r: StoredKpiV2, key: KpiPartKey) => {
  const part = partOf(r, key);
  return part ? quality(part) : null;
};

const periodQuality = (p: StoredKpiV2['responsibilityPeriods'][number]) =>
  quality({
    score: p.branchScore,
    preliminaryScore: p.branchPreliminaryScore,
    reasonCode: p.branchReasonCode,
    counts: p.branchCounts,
    evidenceCoverage: p.branchEvidenceCoverage,
  });

export function buildHrKpiV2Feed(input: {
  period: string;
  periodStart: string;
  periodEnd: string;
  generatedAt: Date;
  results: StoredKpiV2[];
  branches: { id: string; name: string }[];
  employees: { id: string; name: string; role: string; status: string }[];
  /** v1 score per employee, for comparison only. */
  legacy: Map<string, number | null>;
  linked: LinkedIds;
}) {
  const { linked } = input;
  const isPerson = (r: StoredKpiV2) => r.scope === 'employee' || r.scope === 'leader';
  const results = input.results.filter(
    (r) => linked.branches.has(r.branchId) && (!isPerson(r) || linked.employees.has(r.subjectId))
  );
  const branchName = new Map(input.branches.map((b) => [b.id, b.name]));
  const person = new Map(input.employees.map((e) => [e.id, e]));
  const branchResult = new Map(results.filter((r) => r.scope === 'branch').map((r) => [r.subjectId, r]));
  return {
    apiVersion: KPI_V2_API_VERSION,
    formulaVersion: KPI_V2_FORMULA_VERSION,
    // Grows whenever any result in this answer changes.
    revision: results.reduce((sum, r) => sum + r.revision, 0),
    generatedAt: input.generatedAt.toISOString(),
    period: input.period,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    /** The oldest one, so every number below is at least this fresh. */
    dataThrough: results.reduce<string | null>((min, r) => (!min || r.dataThrough < min ? r.dataThrough : min), null),
    timeZone: 'Asia/Amman',
    employmentDecisionUse: false,
    /** Days watched to adjust the rules. No action may be based on them. */
    calibration: KPI_V2_CALIBRATION,
    employees: results
      .filter(isPerson)
      .map((r) => {
        const e = person.get(r.subjectId);
        const branch = branchResult.get(r.branchId);
        return {
          employeeId: r.subjectId,
          name: e?.name ?? null,
          role: e?.role ?? null,
          employeeStatus: e?.status ?? null,
          stationIds: r.stationIds ?? [],
          branch: { id: r.branchId, name: branchName.get(r.branchId) ?? null },
          resultId: r.resultId,
          revision: r.revision,
          track: r.track,
          /** QC sends parts only, for staff and managers. `score` is always null. */
          finalScoreBy: 'HRM' as const,
          score: r.score,
          scoreStatus: r.rated ? 'parts_only' : 'not_rated',
          qcPartsStatus: readiness(r),
          preliminaryScore: r.preliminaryScore,
          evidenceCoverage: coveragePercent(r.evidenceCoverage),
          reasonCode: r.reasonCode,
          insufficientData: r.gaps,
          formulaVersion: r.formulaVersion,
          dataThrough: r.dataThrough,
          components: r.components,
          rated: r.rated,
          weights: r.parts ? weightsOf(r.parts) : null,
          /** Percent of the final score that the HRM adds itself. */
          hrmWeight: !r.rated ? null : r.scope === 'employee' ? KPI_V2_HRM_WEIGHT : 0,
          quality: {
            personal: r.scope === 'employee' ? quality(partOf(r, 'ownTasks') ?? r) : null,
            station: partQuality(r, 'stationQuality'),
            branch: branch ? quality(branch) : null,
            branchQuality: partQuality(r, 'branchQuality'),
            teamFollowUp: partQuality(r, 'teamFollowUp'),
            correctiveActions: partQuality(r, 'correctiveActions'),
          },
          comparison: {
            legacy: { score: input.legacy.get(r.subjectId) ?? null, formulaVersion: LEGACY_FORMULA_VERSION },
            current: { score: r.score, formulaVersion: r.formulaVersion },
          },
          sharedTasksPerformed: r.sharedTasksPerformed,
          criticalViolations: r.criticalAlerts,
          responsibilityPeriods: r.responsibilityPeriods.filter((p) => linked.branches.has(p.branchId)).map((p) => ({
            branchId: p.branchId,
            from: p.from,
            to: p.to,
            startUnknown: p.startUnknown ?? false,
            quality: periodQuality(p),
          })),
        };
      }),
    branches: [...branchResult.values()].map((r) => ({
      branchId: r.subjectId,
      name: branchName.get(r.subjectId) ?? null,
      resultId: r.resultId,
      revision: r.revision,
      track: r.track,
      dataThrough: r.dataThrough,
      quality: quality(r),
      components: r.components,
      criticalViolations: r.criticalAlerts,
      violations: (r.violationList ?? []).map((v) => ({
        ...v,
        employeeId: v.employeeId && linked.employees.has(v.employeeId) ? v.employeeId : null,
      })),
      leaders: r.responsibilityPeriods.filter((p) => linked.employees.has(p.employeeId)).map((p) => ({ employeeId: p.employeeId, from: p.from, to: p.to })),
      periods: r.responsibilityPeriods.filter((p) => linked.employees.has(p.employeeId)).map((p) => ({
        employeeId: p.employeeId,
        from: p.from,
        to: p.to,
        startUnknown: p.startUnknown ?? false,
        quality: periodQuality(p),
      })),
    })),
  };
}
