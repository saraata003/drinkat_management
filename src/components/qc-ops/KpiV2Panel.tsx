'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import type { KpiReasonCode, KpiScope, KpiV2ComponentKey } from '@/lib/kpi-v2-engine';
import type { StoredKpiV2 } from '@/lib/kpi-v2-data';

type Row = StoredKpiV2 & { name: string; branchName: string };
type Payload = { period: string; view: 'organization' | 'branch' | 'self'; results: Row[] };

const TEXT = {
  ar: {
    title: 'مؤشرات الأداء',
    tabNew: 'الحساب الجديد',
    tabOld: 'الحساب السابق',
    draft: 'للمراجعة فقط. لا يؤثر على الراتب أو المكافآت أو الخصومات أو الإنذارات.',
    archive: 'الحساب الجديد يبدأ من 1/1/2027، ولا يحسب أي مهام قبله.',
    previousMonth: 'الشهر السابق',
    nextMonth: 'الشهر التالي',
    scopes: { branch: 'الفرع', leader: 'الإدارة', employee: 'الموظفون' },
    self: { branch: 'فرعي', leader: 'نتيجتي', employee: 'نتيجتي' },
    reasons: {
      OK: 'نهائية',
      NO_TASKS: 'لا مهام شخصية',
      AWAITING_REVIEW: 'بانتظار مراجعة الجودة',
      INCOMPLETE: 'أولية، البيانات غير مكتملة',
      SOURCE_UNAVAILABLE: 'تعذّر الوصول لبيانات الدوام',
      HRM_NOT_LINKED: 'أولية، الدوام غير مربوط بعد',
    },
    noTasksBranch: 'لا مهام مطلوبة',
    notRated: 'بدون تقييم شخصي، عمله محسوب على الفرع',
    parts: {
      personal: 'المهام الشخصية',
      branchOnShift: 'الفرع وقت الشفت',
      branchQuality: 'جودة الفرع',
      admin: 'المهام الإدارية',
      teamFollowUp: 'متابعة الفريق',
    },
    settings: 'إعدادات الموظفين',
    settingsNote: 'ثلاثة إعدادات منفصلة، تغيير واحد لا يغيّر الباقي ولا يمس العقد أو الحساب. المحطة والشفت يُطبقان على المهام التي لم يبدأ وقتها.',
    kpi: 'يخضع للتقييم',
    photo: 'مسؤول عن التصوير',
    station: 'المحطة',
    shift: 'الشفت',
    stations: { barista: 'باريستا', kitchen: 'مطبخ' },
    shifts: { morning: 'صباح', midday: 'ظهر', night: 'ليل' },
    times: { morning: '8:00 – 14:00', midday: '14:00 – 20:00', night: '20:00 – 8:00' },
    stationByHrm: 'حسب الـHR',
    shiftByHrm: 'حسب الشفت المنشور',
    yes: 'نعم',
    no: 'لا',
    states: { on: 'نعم', off: 'لا', unknown: 'غير محدد في الـHR' },
    byHand: 'اختيارك',
    byHrm: 'حسب الـHR',
    reset: 'رجّعه حسب الـHR',
    kpiNoPhoto: 'لن تصله مهام قياس بالصور. إذا ما كان عنده مهام شخصية ثانية، تبقى نتيجته غير مكتملة.',
    photoNoKpi: 'يصوّر بدون تقييم شخصي، وعمله يُحسب على الفرع.',
    saveError: 'لم يُحفظ التغيير. حاول مرة ثانية.',
    components: {
      on_time_execution: 'التنفيذ بالموعد',
      approved_quality: 'جودة الفحوصات المراجَعة',
      issue_resolution: 'معالجة المشاكل ضمن المهلة',
    },
    noEvidence: 'لا بيانات، وزنه موزّع على الباقي',
    few: 'بيانات قليلة، لم يُحتسب',
    counts: {
      required: 'المطلوب',
      completed: 'المنجز',
      missed: 'غير المنجز',
      completedLate: 'المتأخر',
      reviewed: 'المراجَع',
      rejected: 'المرفوض',
      pendingQc: 'بانتظار QC',
      notDueYet: 'لم يحن موعده',
    },
    critical: 'تنبيه: مخالفات حرجة',
    open: 'مفتوحة',
    closed: 'مغلقة',
    shared: 'مهام مشتركة نفّذها',
    sharedSelf: 'مهام مشتركة نفّذتها',
    sharedNote: 'مسجّلة باسم المنفّذ، وتُحسب على الفرع.',
    responsibility: 'فترات المسؤولية',
    empty: 'لا توجد نتائج لهذا الشهر.',
    error: 'تعذّر تحميل النتائج. حاول مرة ثانية.',
    loading: 'جارٍ التحميل…',
    through: 'البيانات حتى',
    revision: 'الإصدار',
  },
  en: {
    title: 'KPI',
    tabNew: 'New calculation',
    tabOld: 'Previous calculation',
    draft: 'For review only. Not used for pay, bonuses, deductions or warnings.',
    archive: 'The new calculation starts on 1/1/2027. Earlier tasks are not counted.',
    previousMonth: 'Previous month',
    nextMonth: 'Next month',
    scopes: { branch: 'Branch', leader: 'Leaders', employee: 'Employees' },
    self: { branch: 'My branch', leader: 'My result', employee: 'My result' },
    reasons: {
      OK: 'Final',
      NO_TASKS: 'No personal tasks',
      AWAITING_REVIEW: 'Awaiting QC review',
      INCOMPLETE: 'Preliminary, data incomplete',
      SOURCE_UNAVAILABLE: 'Attendance data unavailable',
      HRM_NOT_LINKED: 'Preliminary, attendance not linked yet',
    },
    noTasksBranch: 'No required tasks',
    notRated: 'No personal score, work counts on the branch',
    parts: {
      personal: 'Own tasks',
      branchOnShift: 'Branch during shifts',
      branchQuality: 'Branch quality',
      admin: 'Administrative tasks',
      teamFollowUp: 'Team follow-up',
    },
    settings: 'Employee settings',
    settingsNote: 'Three separate settings. Changing one leaves the others, the contract and the account alone. Station and shift apply to tasks whose time has not started.',
    kpi: 'Has a KPI',
    photo: 'Takes photos',
    station: 'Station',
    shift: 'Shift',
    stations: { barista: 'Barista', kitchen: 'Kitchen' },
    shifts: { morning: 'Morning', midday: 'Midday', night: 'Night' },
    times: { morning: '8:00 – 14:00', midday: '14:00 – 20:00', night: '20:00 – 8:00' },
    stationByHrm: 'From HR',
    shiftByHrm: 'Published shift',
    yes: 'Yes',
    no: 'No',
    states: { on: 'Yes', off: 'No', unknown: 'Not set in HR' },
    byHand: 'Your choice',
    byHrm: 'From HR',
    reset: 'Use HR setting',
    kpiNoPhoto: 'Gets no photo measurements. Without other personal tasks the result stays incomplete.',
    photoNoKpi: 'Takes photos without a personal score. The work counts on the branch.',
    saveError: 'The change was not saved. Try again.',
    components: {
      on_time_execution: 'Done on time',
      approved_quality: 'Quality of reviewed checks',
      issue_resolution: 'Issues resolved in time',
    },
    noEvidence: 'No data, weight shared by the rest',
    few: 'Too little data, not counted',
    counts: {
      required: 'Required',
      completed: 'Done',
      missed: 'Not done',
      completedLate: 'Late',
      reviewed: 'Reviewed',
      rejected: 'Rejected',
      pendingQc: 'Awaiting QC',
      notDueYet: 'Not due yet',
    },
    critical: 'Alert: critical violations',
    open: 'Open',
    closed: 'Closed',
    shared: 'Shared tasks carried out',
    sharedSelf: 'Shared tasks you carried out',
    sharedNote: 'Recorded under the person who did them, scored on the branch.',
    responsibility: 'Responsibility periods',
    empty: 'No results for this month.',
    error: 'Results could not be loaded. Try again.',
    loading: 'Loading…',
    through: 'Data through',
    revision: 'Revision',
  },
} as const;

const SCOPE_ORDER: KpiScope[] = ['branch', 'leader', 'employee'];
const CARD = 'rounded-2xl border border-gray-200 bg-white dark:border-ios-dark-separator dark:bg-ios-dark-elevated';

function currentMonth(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman', year: 'numeric', month: '2-digit' })
    .format(new Date())
    .slice(0, 7);
}

function shiftMonth(period: string, by: number): string {
  const [y, m] = period.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

function MonthStep({ label, onClick, direction }: { label: string; onClick: () => void; direction: 'back' | 'forward' }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="flex h-12 w-12 items-center justify-center text-app-primary touch-manipulation"
    >
      <svg
        viewBox="0 0 24 24"
        className={`h-5 w-5 ${direction === 'back' ? 'rtl:rotate-180' : 'rotate-180 rtl:rotate-0'}`}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        aria-hidden="true"
      >
        <path d="M15 5l-7 7 7 7" />
      </svg>
    </button>
  );
}

export function KpiV2Panel({ legacy }: { legacy: ReactNode }) {
  const { locale } = useLanguage();
  const t = TEXT[locale];
  const [tab, setTab] = useState<'new' | 'old'>('new');
  const [period, setPeriod] = useState(currentMonth);
  const [data, setData] = useState<Payload | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    setData(null);
    setFailed(false);
    fetch(`/api/kpi/v2?period=${period}`, { credentials: 'include', cache: 'no-store', signal: abort.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        setData((await r.json()) as Payload);
      })
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true);
      });
    return () => abort.abort();
  }, [period]);

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div className="grid grid-cols-2 rounded-2xl bg-gray-100 p-1 dark:bg-ios-dark-fill" role="tablist">
        {(['new', 'old'] as const).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`min-h-11 rounded-xl text-sm font-semibold touch-manipulation ${
              tab === id ? 'bg-white text-app-primary shadow-sm dark:bg-ios-dark-elevated' : 'text-app-muted'
            }`}
          >
            {id === 'new' ? t.tabNew : t.tabOld}
          </button>
        ))}
      </div>
      {tab === 'old' ? (
        legacy
      ) : (
        <>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-app-primary">{t.title}</h1>
            <p className="mt-1 text-sm leading-relaxed text-app-muted">{t.draft}</p>
          </div>
          <div className={`flex items-center justify-between ${CARD}`}>
            <MonthStep label={t.previousMonth} onClick={() => setPeriod(shiftMonth(period, -1))} direction="back" />
            <p className="text-base font-semibold text-app-primary" aria-live="polite">
              {new Intl.DateTimeFormat(locale === 'ar' ? 'ar-JO-u-nu-latn' : 'en-GB', {
                timeZone: 'UTC',
                month: 'long',
                year: 'numeric',
              }).format(new Date(`${period}-01T00:00:00Z`))}
            </p>
            <MonthStep label={t.nextMonth} onClick={() => setPeriod(shiftMonth(period, 1))} direction="forward" />
          </div>
          {period < '2027-01' ? (
            <p className="text-sm font-medium text-app-muted">{t.archive}</p>
          ) : null}
          {failed ? <p className="text-sm text-red-600">{t.error}</p> : null}
          {!data && !failed ? <p className="text-sm text-app-muted">{t.loading}</p> : null}
          {data && !data.results.length ? <p className="text-sm text-app-muted">{t.empty}</p> : null}
          {data
            ? SCOPE_ORDER.map((scope) => {
                const rows = data.results
                  .filter((r) => r.scope === scope)
                  .sort((a, b) => a.name.localeCompare(b.name, locale, { numeric: true }));
                if (!rows.length) return null;
                return (
                  <section key={scope} className="space-y-2">
                    <h2 className="text-base font-bold text-app-primary">
                      {data.view === 'self' ? t.self[scope] : t.scopes[scope]}
                    </h2>
                    <ul className="space-y-2">
                      {rows.map((r) => (
                        <ResultCard
                          key={r.resultId}
                          row={r}
                          self={data.view === 'self'}
                          startOpen={data.view === 'self' || (scope === 'branch' && rows.length === 1)}
                        />
                      ))}
                    </ul>
                  </section>
                );
              })
            : null}
          {data?.view === 'organization' ? <EmployeeSettings /> : null}
        </>
      )}
    </div>
  );
}

type Person = {
  id: string;
  name: string;
  branchName: string;
  kpi: 'on' | 'off' | 'unknown';
  source: 'manual' | 'hrm';
  photoTasks: boolean;
  leader: boolean;
  station: 'barista' | 'kitchen' | null;
  shift: 'morning' | 'midday' | 'night' | null;
};

function Switch({ label, on, disabled, onChange }: { label: string; on: boolean; disabled: boolean; onChange: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
      className="flex h-11 w-14 shrink-0 items-center touch-manipulation disabled:opacity-50"
    >
      <span
        className={`flex h-8 w-14 items-center rounded-full p-1 ${
          on ? 'justify-end bg-green-600' : 'justify-start bg-gray-300 dark:bg-ios-dark-fill'
        }`}
      >
        <span className="h-6 w-6 rounded-full bg-white shadow-sm" />
      </span>
    </button>
  );
}

function Choice({
  label,
  value,
  fallback,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: string | null;
  fallback: string;
  options: [string, string][];
  disabled: boolean;
  onChange: (value: string | null) => void;
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-sm font-semibold text-app-primary">{label}</span>
      <select
        value={value ?? ''}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value || null)}
        className="min-h-12 w-full rounded-xl border border-gray-200 bg-white px-3 text-base text-app-primary disabled:opacity-50 dark:border-ios-dark-separator dark:bg-ios-dark-elevated"
      >
        <option value="">{fallback}</option>
        {options.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Shown only to people the API lets in: the owner and HR reviewers. */
function EmployeeSettings() {
  const { locale } = useLanguage();
  const t = TEXT[locale];
  const [people, setPeople] = useState<Person[]>([]);
  const [canEditPhotos, setCanEditPhotos] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = () =>
    fetch('/api/kpi/v2/employees', { credentials: 'include', cache: 'no-store' })
      .then(async (r) => {
        const body = r.ok ? ((await r.json()) as { employees: Person[]; canEditPhotos: boolean }) : null;
        setPeople(body?.employees ?? []);
        setCanEditPhotos(body?.canEditPhotos ?? false);
      })
      .catch(() => setPeople([]));
  useEffect(() => {
    void load();
  }, []);

  async function send(url: string, method: 'PUT' | 'POST', body: object) {
    setBusy(true);
    setFailed(false);
    const ok = await fetch(url, {
      method,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(
      (r) => r.ok,
      () => false
    );
    if (ok) await load();
    setFailed(!ok);
    setBusy(false);
  }
  const save = (employeeId: string, change: { enabled?: boolean | null; station?: string | null; shift?: string | null }) =>
    void send('/api/kpi/v2/employees', 'PUT', { employeeId, ...change });

  if (!people.length) return null;
  return (
    <section className="space-y-2">
      <h2 className="text-base font-bold text-app-primary">{t.settings}</h2>
      <p className="text-sm leading-relaxed text-app-muted">{t.settingsNote}</p>
      {failed ? (
        <p role="alert" className="text-sm text-red-600">
          {t.saveError}
        </p>
      ) : null}
      <ul className={`divide-y divide-gray-200 dark:divide-ios-dark-separator ${CARD}`}>
        {people.map((p) => {
          const summary = [
            `${t.kpi}: ${t.states[p.kpi]}`,
            `${t.photo}: ${p.photoTasks ? t.yes : t.no}`,
            p.station && t.stations[p.station],
            p.shift && t.shifts[p.shift],
          ].filter(Boolean);
          const hint = p.leader ? null : p.kpi === 'on' && !p.photoTasks ? t.kpiNoPhoto : p.kpi === 'off' && p.photoTasks ? t.photoNoKpi : null;
          return (
            <li key={p.id}>
              <button
                type="button"
                aria-expanded={open === p.id}
                onClick={() => setOpen(open === p.id ? null : p.id)}
                className="flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-start touch-manipulation"
              >
                <span className="min-w-0">
                  <span className="block truncate font-semibold text-app-primary">{p.name}</span>
                  <span className="block text-xs text-app-muted">{p.branchName}</span>
                  <span className="block text-xs text-app-muted">{summary.join(' · ')}</span>
                </span>
                <svg
                  viewBox="0 0 24 24"
                  className={`h-5 w-5 shrink-0 text-app-muted ${open === p.id ? 'rotate-180' : ''}`}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  aria-hidden="true"
                >
                  <path d="M5 9l7 7 7-7" />
                </svg>
              </button>
              {open === p.id ? (
                <div className="space-y-3 px-4 pb-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-app-primary">{t.kpi}</p>
                      <p className="text-xs text-app-muted">
                        {t.states[p.kpi]} · {p.source === 'manual' ? t.byHand : t.byHrm}
                      </p>
                      {p.source === 'manual' ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => save(p.id, { enabled: null })}
                          className="min-h-11 text-xs font-semibold text-app-primary underline touch-manipulation disabled:opacity-50"
                        >
                          {t.reset}
                        </button>
                      ) : null}
                    </div>
                    <Switch
                      label={`${t.kpi} · ${p.name}`}
                      on={p.kpi === 'on'}
                      disabled={busy}
                      onChange={() => save(p.id, { enabled: p.kpi !== 'on' })}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-sm font-semibold text-app-primary">{t.photo}</p>
                    <Switch
                      label={`${t.photo} · ${p.name}`}
                      on={p.photoTasks}
                      disabled={busy || !canEditPhotos}
                      onChange={() =>
                        void send('/api/photo-ops/employees', 'POST', { employeeId: p.id, required: !p.photoTasks })
                      }
                    />
                  </div>
                  {p.leader ? null : (
                    <div className="grid grid-cols-2 gap-3">
                      <Choice
                        label={t.station}
                        value={p.station}
                        fallback={t.stationByHrm}
                        options={Object.entries(t.stations)}
                        disabled={busy}
                        onChange={(station) => save(p.id, { station })}
                      />
                      <Choice
                        label={t.shift}
                        value={p.shift}
                        fallback={t.shiftByHrm}
                        options={(Object.keys(t.shifts) as (keyof typeof t.shifts)[]).map((k) => [
                          k,
                          `${t.shifts[k]} (${t.times[k]})`,
                        ])}
                        disabled={busy}
                        onChange={(shift) => save(p.id, { shift })}
                      />
                    </div>
                  )}
                  {hint ? <p className="text-xs leading-relaxed text-app-muted">{hint}</p> : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ResultCard({ row, self, startOpen }: { row: Row; self: boolean; startOpen: boolean }) {
  const { locale } = useLanguage();
  const t = TEXT[locale];
  const [open, setOpen] = useState(startOpen);
  const shown = row.score ?? row.preliminaryScore;
  const parts = row.parts;
  const reason: string = !row.rated
    ? t.notRated
    : row.reasonCode === 'NO_TASKS' && row.scope === 'branch'
      ? t.noTasksBranch
      : t.reasons[row.reasonCode as KpiReasonCode];
  const alerts = row.criticalAlerts;
  const hasTasks = row.counts.required + row.counts.notDueYet + row.counts.excluded > 0;
  return (
    <li className={CARD}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-start touch-manipulation"
      >
        <span className="min-w-0">
          <span className="block truncate font-semibold text-app-primary">{row.name}</span>
          <span className="block text-xs text-app-muted">
            {row.scope === 'branch' || self ? reason : `${row.branchName} · ${reason}`}
          </span>
        </span>
        <span
          className={`shrink-0 text-2xl font-bold tabular-nums ${row.score == null ? 'text-app-muted' : 'text-app-primary'}`}
        >
          {shown == null ? '—' : shown.toFixed(0)}
        </span>
      </button>
      {alerts.length ? (
        <div className="mx-4 mb-3 rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">
          <p className="font-bold">
            {t.critical} ({alerts.length})
          </p>
          <ul className="mt-1 space-y-0.5">
            {alerts.map((a) => (
              <li key={a.issueId}>
                {a.label || a.questionKey} · {a.resolvedAt ? t.closed : t.open}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {open ? (
        <div className="space-y-4 px-4 pb-4 text-sm">
          {parts ? (
            <ul className="space-y-2">
              {parts.map((p) => (
                <li key={p.key} className="flex items-baseline justify-between gap-3">
                  <span className="font-semibold">
                    {t.parts[p.key]}{' '}
                    <span className="font-normal text-app-muted">({p.weight}%)</span>
                  </span>
                  <span className="font-bold tabular-nums">
                    {(p.score ?? p.preliminaryScore)?.toFixed(0) ?? '—'}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {hasTasks && row.rated ? (
            <>
              <ul className="space-y-2">
                {row.components.map((c) => (
                  <li key={c.key} className="flex items-baseline justify-between gap-3">
                    <span>
                      {t.components[c.key as KpiV2ComponentKey]}{' '}
                      <span className="text-app-muted">({c.weight}%)</span>
                      {!c.counted ? (
                        <span className="block text-xs text-app-muted">{c.evidenceCount ? t.few : t.noEvidence}</span>
                      ) : null}
                    </span>
                    <span className="font-semibold tabular-nums">{c.score == null ? '—' : c.score.toFixed(0)}</span>
                  </li>
                ))}
              </ul>
              <dl className="grid grid-cols-4 gap-2 text-center">
                {(Object.keys(t.counts) as (keyof typeof t.counts)[]).map((k) => (
                  <div key={k} className="rounded-xl bg-gray-50 px-1 py-2 dark:bg-ios-dark-fill">
                    <dd className="text-base font-bold tabular-nums text-app-primary">{row.counts[k]}</dd>
                    <dt className="text-xs text-app-muted">{t.counts[k]}</dt>
                  </div>
                ))}
              </dl>
            </>
          ) : null}
          {row.sharedTasksPerformed ? (
            <p>
              <span className="font-semibold">{self ? t.sharedSelf : t.shared}: </span>
              <span className="font-bold tabular-nums">{row.sharedTasksPerformed.completed}</span>
              <span className="block text-xs text-app-muted">{t.sharedNote}</span>
            </p>
          ) : null}
          {row.scope === 'leader' && row.responsibilityPeriods.length ? (
            <div>
              <p className="font-semibold">{t.responsibility}</p>
              <ul>
                {row.responsibilityPeriods.map((p) => (
                  <li key={`${p.branchId}:${p.from}`} className="flex justify-between gap-3 tabular-nums">
                    <bdi>
                      {p.from} – {p.to}
                    </bdi>
                    <span className="font-semibold">
                      {(p.branchScore ?? p.branchPreliminaryScore)?.toFixed(0) ?? '—'}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="text-xs text-app-muted">
            {t.through}{' '}
            <bdi>
              {new Intl.DateTimeFormat('en-GB', {
                timeZone: 'Asia/Amman',
                dateStyle: 'short',
                timeStyle: 'short',
              }).format(new Date(row.dataThrough))}
            </bdi>{' '}
            · {t.revision} {row.revision}
          </p>
        </div>
      ) : null}
    </li>
  );
}
