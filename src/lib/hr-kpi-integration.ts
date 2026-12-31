import { createHash, timingSafeEqual } from 'crypto';
import { parseStoredKpiExplanation, resolveKpiPeriod, type KpiRange } from '@/lib/kpi-compute';
import { kpiDisplayedTotal } from '@/lib/kpi-rank';

/** Shorter keys are treated as not configured, so a weak placeholder never opens the endpoint. */
export const HR_KPI_API_KEY_MIN_LENGTH = 32;

const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * Gate for the external HR system: `X-API-Key` or `Authorization: Bearer`. Header only: a key in the URL would end up in request logs.
 * Returns the refusal to send, or null when the caller is allowed.
 */
export function requireHrIntegrationKey(req: Request, configured = process.env.HR_KPI_API_KEY): Response | null {
  const secret = configured?.trim() ?? '';
  if (secret.length < HR_KPI_API_KEY_MIN_LENGTH) {
    return Response.json({ error: 'HR integration is not configured' }, { status: 501 });
  }
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
  const given = (req.headers.get('x-api-key') ?? bearer ?? '').trim();
  if (!given || !timingSafeEqual(digest(given), digest(secret))) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return null;
}

/** Strict on purpose: a mistyped period must fail, not silently return today's scores. */
export function parseHrKpiPeriod(raw: string | null): { range: KpiRange; periodKey: string } | null {
  const value = raw?.trim() ?? '';
  const month = /^\d{4}-(\d{2})$/.exec(value);
  if (month) return Number(month[1]) >= 1 && Number(month[1]) <= 12 ? resolveKpiPeriod(value) : null;
  const week = /^\d{4}-W(\d{2})$/.exec(value);
  if (week) return Number(week[1]) >= 1 && Number(week[1]) <= 53 ? resolveKpiPeriod(value) : null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(`${value}T00:00:00Z`);
    const real = !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
    return real ? resolveKpiPeriod(value) : null;
  }
  return null;
}

/**
 * published: `score` is a number. provisional: branch-level only, no individual score.
 * not_rated: calculated, but without enough evidence. not_calculated: nothing stored for the period.
 */
export type HrKpiScoreStatus = 'published' | 'provisional' | 'not_rated' | 'not_calculated';

export type HrKpiEmployeeInput = {
  id: string;
  name: string;
  role: string;
  status: string;
  branch: { id: string; name: string };
};

export function toHrKpiRecord(
  employee: HrKpiEmployeeInput,
  stored: { total: number | null; explanationJson: string } | undefined,
  review: { status: string; reviewedAt: Date | null } | undefined
) {
  const explanation = stored ? parseStoredKpiExplanation(stored.explanationJson, stored.total) : null;
  const score = explanation ? kpiDisplayedTotal(explanation) : null;
  const scoreStatus: HrKpiScoreStatus = !explanation
    ? 'not_calculated'
    : explanation.individualScorePublished === false
      ? 'provisional'
      : score == null
        ? 'not_rated'
        : 'published';
  return {
    employeeId: employee.id,
    name: employee.name,
    role: employee.role,
    employeeStatus: employee.status,
    branch: { id: employee.branch.id, name: employee.branch.name },
    score,
    scoreStatus,
    components: (explanation?.components ?? []).map((c) => ({
      key: c.key,
      weight: c.weight,
      score: c.raw,
      status: c.status,
      evidenceCount: c.evidenceCount,
    })),
    hrReview: review
      ? { status: review.status, reviewedAt: review.reviewedAt?.toISOString() ?? null }
      : null,
  };
}
