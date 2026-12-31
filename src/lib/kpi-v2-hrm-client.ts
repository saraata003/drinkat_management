import type { PrismaClient } from '@prisma/client';
import {
  emptyDuty,
  STATIONS,
  type BranchDay,
  type DutyDay,
  type DutyPerson,
  type DutyDayStatus,
  type DutySnapshot,
  type ResponsibilityPeriod,
  type StationKey,
} from '@/lib/kpi-v2-duty';

/** Read-only client for the HRM duty API: GET /api/integrations/qc/duty?from&to with X-API-Key. */

const MIN_KEY_LENGTH = 32;
const TIMEOUT_MS = 15_000;
/** The HRM allows 30 reads a minute for everybody, and the paged task feed asks for the same month. */
const CACHE_MS = 5 * 60_000;

/** QcAppConfig row linking HRM ids to ids here: {"employees":{"<hrm>":"<here>"},"branches":{...}} */
export const HRM_ID_MAP_KEY = 'hrm_id_map:v1';

const STATUS: Record<string, DutyDayStatus> = {
  on_duty: 'working',
  approved_leave: 'leave',
  holiday: 'holiday',
  weekly_off: 'not_scheduled',
  not_scheduled: 'not_scheduled',
  not_employed: 'not_scheduled',
};

type HrmDutyResponse = {
  apiVersion: number;
  /** The HRM's fixed stations: `stationRef` is one station of one branch. */
  stations: { stationRef: string; stationId: string; branchId: string }[];
  employees: {
    employeeId: string;
    employmentType?: string | null;
    active?: boolean | null;
    jobTitle?: string | null;
    jobTitleKey?: string | null;
    /** null: managers, cashiers and others without a station. */
    stationRef?: string | null;
    days: {
      date: string;
      branchId: string | null;
      status: string;
      shiftStart: string | null;
      shiftEnd: string | null;
      overnight?: boolean;
      /** That day's station, already settled by the HRM: roster first, then the employee's file, then the title. */
      stationRef?: string | null;
      /** Stable per person and day. `shiftId` is only the template's, so it is second choice. */
      shiftOccurrenceId?: string | null;
      shiftId?: string | null;
    }[];
  }[];
  branches: { branchId: string; days: { date: string; open: boolean | null }[] }[];
  responsibilities: { branchId: string; employeeId: string; from: string | null; to: string | null }[];
};

export type HrmIdMap = { employees: Record<string, string>; branches: Record<string, string> };

/** Jordan has stayed on UTC+3 all year since 2022. */
const ammanInstant = (day: string, hm: string, addDays = 0) =>
  new Date(new Date(`${day}T${hm}:00+03:00`).getTime() + addDays * 86_400_000);

/** By the HRM's own reference only, and only in the branch it belongs to. Names and titles are never read. */
export function stationByRef(
  stations: HrmDutyResponse['stations'],
  ref: string | null | undefined,
  hrmBranchId?: string | null
): StationKey | undefined {
  const found = ref ? stations.find((s) => s.stationRef === ref) : undefined;
  if (!found || (hrmBranchId && found.branchId !== hrmBranchId)) return undefined;
  return STATIONS.find((s) => s === found.stationId);
}

/**
 * HRM response to the shape the engine reads. Anything unknown (an unlinked person, a status we do not
 * know, `open: null`) is left out, and the engine treats a missing day as unknown, never as a miss.
 */
export function toDutySnapshot(body: HrmDutyResponse, ids: HrmIdMap): DutySnapshot {
  const people: DutyPerson[] = [];
  const employeeDays: DutyDay[] = [];
  for (const e of body.employees) {
    const employeeId = ids.employees[e.employeeId];
    if (!employeeId) continue;
    people.push({
      employeeId,
      employmentType: e.employmentType === 'full_time' || e.employmentType === 'part_time' ? e.employmentType : null,
      active: typeof e.active === 'boolean' ? e.active : null,
      ...(e.jobTitle ? { jobTitle: e.jobTitle } : {}),
    });
    for (const d of e.days) {
      // Nobody the HRM has stopped is given work, even with an old shift still published.
      const status = e.active === false && d.status === 'on_duty' ? 'not_scheduled' : STATUS[d.status];
      const branchId = d.branchId ? ids.branches[d.branchId] : undefined;
      if (!status) continue;
      if (status !== 'working') {
        employeeDays.push({ employeeId, day: d.date, status, branchId });
        continue;
      }
      if (!d.shiftStart || !d.shiftEnd) continue;
      const ref = d.stationRef === undefined ? e.stationRef : d.stationRef;
      const station = stationByRef(body.stations, ref, d.branchId);
      const endsNextDay = d.overnight === true || d.shiftEnd <= d.shiftStart;
      employeeDays.push({
        employeeId,
        day: d.date,
        status,
        branchId,
        jobGroup: station,
        ...(station && ref ? { stationRef: ref } : {}),
        shiftStartAt: ammanInstant(d.date, d.shiftStart),
        shiftEndAt: ammanInstant(d.date, d.shiftEnd, endsNextDay ? 1 : 0),
        shiftId: d.shiftOccurrenceId ?? d.shiftId ?? undefined,
      });
    }
  }
  const staffed = new Set(employeeDays.filter((d) => d.status === 'working').map((d) => `${d.branchId}:${d.day}`));
  const branchDays: BranchDay[] = [];
  for (const b of body.branches) {
    const branchId = ids.branches[b.branchId];
    if (!branchId) continue;
    for (const d of b.days) {
      // The HRM often has no opening calendar. Somebody published on duty there means it was open.
      const open = d.open ?? (staffed.has(`${branchId}:${d.date}`) ? true : null);
      if (open !== null) branchDays.push({ branchId, day: d.date, open });
    }
  }
  const responsibilityPeriods: ResponsibilityPeriod[] = [];
  for (const r of body.responsibilities) {
    const branchId = ids.branches[r.branchId];
    const employeeId = ids.employees[r.employeeId];
    if (!branchId || !employeeId) continue;
    responsibilityPeriods.push({
      employeeId,
      branchId,
      from: r.from ?? '0001-01-01',
      to: r.to ?? '9999-12-31',
      ...(r.from ? {} : { startUnknown: true }),
    });
  }
  return { state: 'linked', people, employeeDays, branchDays, responsibilityPeriods };
}

function isDutyResponse(body: unknown): body is HrmDutyResponse {
  const b = body as HrmDutyResponse | null;
  return (
    b?.apiVersion === 2 &&
    Array.isArray(b.stations) &&
    Array.isArray(b.employees) &&
    b.employees.every((e) => Array.isArray(e?.days)) &&
    Array.isArray(b.branches) &&
    b.branches.every((x) => Array.isArray(x?.days)) &&
    Array.isArray(b.responsibilities)
  );
}

const cache = new Map<string, { at: number; body: HrmDutyResponse }>();

/** No URL or key: not linked. Any refusal, timeout or unexpected answer: unavailable. Never throws. */
export async function fetchHrmDuty(
  days: { from: string; to: string },
  opts: { url?: string; key?: string; fetcher?: typeof fetch; now?: number } = {}
): Promise<HrmDutyResponse | 'not_linked' | 'unavailable'> {
  const url = (opts.url ?? process.env.HRM_DUTY_API_URL)?.trim();
  const key = (opts.key ?? process.env.HRM_DUTY_API_KEY)?.trim() ?? '';
  if (!url || key.length < MIN_KEY_LENGTH) return 'not_linked';
  const now = opts.now ?? Date.now();
  const cacheKey = `${url}|${days.from}|${days.to}`;
  const hit = cache.get(cacheKey);
  if (hit && now - hit.at < CACHE_MS) return hit.body;
  try {
    const target = new URL('/api/integrations/qc/duty', url);
    if (target.protocol !== 'https:') throw new Error('HRM_DUTY_API_URL must be https');
    target.search = new URLSearchParams(days).toString();
    const res = await (opts.fetcher ?? fetch)(target.toString(), {
      headers: { 'X-API-Key': key },
      // A followed redirect would carry the key to another host.
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status !== 200) {
      const code = ((await res.json().catch(() => null)) as { code?: string } | null)?.code;
      throw new Error(`HTTP ${res.status} ${code ?? ''}`.trim());
    }
    const body: unknown = await res.json();
    if (!isDutyResponse(body)) throw new Error('unexpected response shape');
    cache.set(cacheKey, { at: now, body });
    return body;
  } catch (e) {
    console.error('[kpi-v2] HRM duty read failed:', e instanceof Error ? e.message : 'unknown error');
    return 'unavailable';
  }
}

async function savedLinks(prisma: PrismaClient): Promise<Partial<HrmIdMap>> {
  const row = await prisma.qcAppConfig.findUnique({ where: { key: HRM_ID_MAP_KEY } });
  try {
    return (JSON.parse(row?.value ?? '{}') ?? {}) as Partial<HrmIdMap>;
  } catch {
    console.error(`[kpi-v2] ${HRM_ID_MAP_KEY} is not valid JSON`);
    return {};
  }
}

/** Ids here with a saved link. Nobody else, and no other branch, leaves in the feeds the HRM reads. */
export type LinkedIds = { employees: Set<string>; branches: Set<string> };
export async function loadLinkedIds(prisma: PrismaClient): Promise<LinkedIds> {
  const saved = await savedLinks(prisma);
  return { employees: new Set(Object.values(saved.employees ?? {})), branches: new Set(Object.values(saved.branches ?? {})) };
}

/** Saved links first; an HRM id that already equals an id here needs no link. */
export async function loadHrmIdMap(prisma: PrismaClient): Promise<HrmIdMap> {
  const [saved, employees, branches] = await Promise.all([
    savedLinks(prisma),
    prisma.employee.findMany({ select: { id: true } }),
    prisma.branch.findMany({ select: { id: true } }),
  ]);
  const own = (rows: { id: string }[]) => Object.fromEntries(rows.map((r) => [r.id, r.id]));
  return {
    employees: { ...own(employees), ...saved.employees },
    branches: { ...own(branches), ...saved.branches },
  };
}

/** QcAppConfig row with the HRM's stations, from its last good answer: {"<stationRef>":{"branchId":"<here>","stationId":"barista"}} */
export const HRM_STATIONS_KEY = 'hrm_stations:v1';
type SavedStations = Record<string, { branchId: string; stationId: string }>;

/** The HRM's reference for a station of a branch here, or null. Read from the saved list, so an outage changes nothing. */
export async function loadStationRefs(prisma: PrismaClient) {
  const row = await prisma.qcAppConfig.findUnique({ where: { key: HRM_STATIONS_KEY } });
  const saved = JSON.parse(row?.value ?? '{}') as SavedStations;
  const refs = new Map(Object.entries(saved).map(([ref, s]) => [`${s.branchId}:${s.stationId}`, ref]));
  return (branchId: string, stationId: string | null) => refs.get(`${branchId}:${stationId}`) ?? null;
}

/** QcAppConfig row with the state of the HRM link. Counts only: no names, no key. */
export const HRM_SYNC_KEY = 'hrm_sync:v1';

export type HrmSync = {
  state: DutySnapshot['state'];
  lastAttemptAt: string;
  lastSuccessAt: string | null;
  from: string;
  to: string;
  /** From the last good answer. */
  counts: {
    people: number;
    linkedPeople: number;
    branches: number;
    linkedBranches: number;
    onDutyDays: number;
    withEmploymentType: number;
    withStation: number;
    withJobTitle?: number;
    withShiftId: number;
  } | null;
};

export async function readHrmSync(prisma: PrismaClient): Promise<HrmSync | null> {
  const row = await prisma.qcAppConfig.findUnique({ where: { key: HRM_SYNC_KEY } });
  try {
    return row ? (JSON.parse(row.value) as HrmSync) : null;
  } catch {
    return null;
  }
}

/** `record` keeps the outcome for the status card. A failed read never erases the last good one. */
export async function loadDutySnapshot(
  prisma: PrismaClient,
  days: { from: string; to: string },
  record = false
): Promise<DutySnapshot> {
  const body = await fetchHrmDuty(days);
  const failed = typeof body === 'string';
  const ids = failed ? null : await loadHrmIdMap(prisma);
  if (record && !failed) {
    const stations: SavedStations = {};
    for (const s of body.stations) {
      const branchId = ids!.branches[s.branchId];
      if (branchId) stations[s.stationRef] = { branchId, stationId: s.stationId };
    }
    const value = JSON.stringify(stations);
    await prisma.qcAppConfig.upsert({ where: { key: HRM_STATIONS_KEY }, create: { key: HRM_STATIONS_KEY, value }, update: { value } });
  }
  if (record) {
    const before = await readHrmSync(prisma);
    const now = new Date().toISOString();
    const worked = failed ? [] : body.employees.flatMap((e) => e.days.filter((d) => d.status === 'on_duty'));
    const value = JSON.stringify({
      state: failed ? body : 'linked',
      lastAttemptAt: now,
      lastSuccessAt: failed ? before?.lastSuccessAt ?? null : now,
      ...days,
      counts: failed
        ? before?.counts ?? null
        : {
            people: body.employees.length,
            linkedPeople: body.employees.filter((e) => ids!.employees[e.employeeId]).length,
            branches: body.branches.length,
            linkedBranches: body.branches.filter((b) => ids!.branches[b.branchId]).length,
            onDutyDays: worked.length,
            withEmploymentType: body.employees.filter((e) => e.employmentType).length,
            withStation: body.employees.filter((e) => stationByRef(body.stations, e.stationRef)).length,
            withJobTitle: body.employees.filter((e) => e.jobTitle || e.jobTitleKey).length,
            withShiftId: worked.filter((d) => d.shiftOccurrenceId ?? d.shiftId).length,
          },
    } satisfies HrmSync);
    await prisma.qcAppConfig.upsert({ where: { key: HRM_SYNC_KEY }, create: { key: HRM_SYNC_KEY, value }, update: { value } });
  }
  return failed ? emptyDuty(body) : toDutySnapshot(body, ids!);
}
