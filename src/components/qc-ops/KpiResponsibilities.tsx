'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';

type Station = 'barista' | 'kitchen';
type Shift = 'all' | 'morning' | 'evening';
type Rule = { station: Station; shift: Shift; primaryEmployeeId: string; substituteEmployeeId: string | null };
type Branch = {
  id: string;
  name: string;
  canEdit: boolean;
  manager: { name: string; source: 'hrm' | 'app' } | null;
  rows: Rule[];
  people: { id: string; name: string; photos: boolean; otherBranch: boolean }[];
};
type Transfer = {
  id: string;
  day: string;
  branchId: string;
  station: Station | null;
  from: string;
  to: string | null;
  reason: keyof (typeof AR)['reasons'];
};

const AR = {
  back: 'الأداء التشغيلي',
  title: 'مسؤوليات المحطات',
  note: 'كل مهمة تنزل لشخص واحد: المسؤول الموجود على رأس عمله حسب الشفت المنشور في الـHR، أو البديل إذا كان غائبًا. التغيير يُطبق على المهام التي لم يبدأ وقتها.',
  manager: 'مدير الفرع',
  managerHrm: 'حسب الـHR',
  managerApp: 'حسب نظام QC، والـHR لم يؤكده',
  none: 'غير محدد',
  split: 'فصل الشفت الصباحي عن المسائي',
  stations: { barista: 'الباريستا', kitchen: 'المطبخ' },
  shifts: { all: 'كل الشفتات', morning: 'الشفت الصباحي', evening: 'الشفت المسائي' },
  primary: 'المسؤول',
  substitute: 'البديل',
  photosOff: 'التصوير مطفي',
  here: 'موظفو الفرع',
  others: 'من فروع أخرى',
  photoHint: 'الشخص اللي التصوير مطفي عنده لا تصله مهام الصور، وتنتقل للبديل.',
  save: 'حفظ المسؤوليات',
  saving: 'جارٍ الحفظ…',
  saved: 'تم الحفظ.',
  saveError: 'لم يُحفظ التغيير. تأكد أن المسؤول والبديل شخصان مختلفان، وحاول مرة ثانية.',
  needPrimary: 'اختر المسؤول أولًا قبل البديل.',
  log: 'سجل تحويل المهام',
  noLog: 'لا توجد مهام محوّلة بعد.',
  nobody: 'بدون مسؤول، على الفرع',
  reasons: {
    ON_LEAVE: 'المسؤول بإجازة',
    HOLIDAY: 'عطلة المسؤول',
    NOT_SCHEDULED: 'المسؤول ليس على جدول اليوم',
    OUTSIDE_SHIFT: 'خارج شفت المسؤول',
    PHOTO_OFF: 'التصوير مطفي عند المسؤول',
    REASSIGNED: 'تغيّر الشفت أو المسؤولية',
  },
  tasks: (n: number) => (n === 1 ? 'مهمة واحدة' : n === 2 ? 'مهمتان' : n <= 10 ? `${n} مهام` : `${n} مهمة`),
  error: 'تعذّر تحميل الصفحة. حاول مرة ثانية.',
  loading: 'جارٍ التحميل…',
};
const EN: typeof AR = {
  back: 'Operational performance',
  title: 'Station responsibilities',
  note: 'Each task goes to one person: whoever is responsible and on duty by the shift published in HR, or the substitute when they are away. Changes apply to tasks whose time has not started.',
  manager: 'Branch manager',
  managerHrm: 'From HR',
  managerApp: 'From QC, not confirmed by HR',
  none: 'Not set',
  split: 'Separate morning and evening shifts',
  stations: { barista: 'Barista', kitchen: 'Kitchen' },
  shifts: { all: 'All shifts', morning: 'Morning shift', evening: 'Evening shift' },
  primary: 'Responsible',
  substitute: 'Substitute',
  photosOff: 'photos off',
  here: 'This branch',
  others: 'Other branches',
  photoHint: 'A person with photos off gets no photo tasks. They go to the substitute.',
  save: 'Save responsibilities',
  saving: 'Saving…',
  saved: 'Saved.',
  saveError: 'The change was not saved. Make sure the two people are different and try again.',
  needPrimary: 'Choose who is responsible before the substitute.',
  log: 'Moved tasks',
  noLog: 'No task has moved yet.',
  nobody: 'No owner, counts on the branch',
  reasons: {
    ON_LEAVE: 'On leave',
    HOLIDAY: 'On holiday',
    NOT_SCHEDULED: 'Not on that day’s schedule',
    OUTSIDE_SHIFT: 'Outside their shift',
    PHOTO_OFF: 'Photos are off for them',
    REASSIGNED: 'Shift or responsibility changed',
  },
  tasks: (n: number) => (n === 1 ? '1 task' : `${n} tasks`),
  error: 'The page could not be loaded. Try again.',
  loading: 'Loading…',
};

const STATIONS: Station[] = ['barista', 'kitchen'];
const CARD = 'rounded-2xl border border-gray-200 bg-white dark:border-ios-dark-separator dark:bg-ios-dark-elevated';
/** Branches the owner wants split by shift. Others can be split on the page. */
const SPLIT_BY_DEFAULT = /cloud kitchen|airport|lumi/i;

export function KpiResponsibilities() {
  const { locale } = useLanguage();
  const t = locale === 'ar' ? AR : EN;
  const [data, setData] = useState<{ branches: Branch[]; transfers: Transfer[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(
    () =>
      fetch('/api/kpi/v2/responsibilities', { credentials: 'include', cache: 'no-store' })
        .then(async (r) => {
          if (!r.ok) throw new Error(String(r.status));
          setData(await r.json());
        })
        .catch(() => setFailed(true)),
    []
  );
  useEffect(() => {
    void load();
  }, [load]);

  const branchName = new Map(data?.branches.map((b) => [b.id, b.name]));
  // A day's tasks that moved together read as one line.
  const moves = new Map<string, Transfer & { count: number }>();
  for (const m of data?.transfers ?? []) {
    const key = [m.day, m.branchId, m.station, m.from, m.to, m.reason].join('|');
    moves.set(key, { ...m, count: (moves.get(key)?.count ?? 0) + 1 });
  }
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div>
        <Link href="/dashboard/kpi" className="inline-flex min-h-11 items-center text-sm font-semibold text-app-muted underline">
          {t.back}
        </Link>
        <h1 className="text-2xl font-bold tracking-tight text-app-primary">{t.title}</h1>
        <p className="mt-1 text-sm leading-relaxed text-app-muted">{t.note}</p>
      </div>
      {failed ? <p className="text-sm text-red-600">{t.error}</p> : null}
      {!data && !failed ? <p className="text-sm text-app-muted">{t.loading}</p> : null}
      {data?.branches.map((b) => <BranchCard key={b.id} branch={b} onSaved={load} />)}
      {data ? (
        <section className="space-y-2">
          <h2 className="text-base font-bold text-app-primary">{t.log}</h2>
          {moves.size ? (
            <ul className={`divide-y divide-gray-200 text-sm dark:divide-ios-dark-separator ${CARD}`}>
              {[...moves].map(([key, m]) => (
                <li key={key} className="px-4 py-3">
                  <p className="font-semibold text-app-primary">
                    {m.from}
                    <span className="font-normal text-app-muted"> {locale === 'ar' ? 'إلى' : 'to'} </span>
                    {m.to ?? t.nobody}
                  </p>
                  <p className="text-xs text-app-muted">
                    <bdi className="tabular-nums">{m.day}</bdi> · {branchName.get(m.branchId)}
                    {m.station ? ` · ${t.stations[m.station]}` : ''} · {t.reasons[m.reason]} · {t.tasks(m.count)}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-app-muted">{t.noLog}</p>
          )}
        </section>
      ) : null}
    </div>
  );
}

type Draft = Record<string, { primary: string; substitute: string }>;
const keyOf = (station: Station, shift: Shift) => `${station}:${shift}`;

function BranchCard({ branch, onSaved }: { branch: Branch; onSaved: () => Promise<unknown> }) {
  const { locale } = useLanguage();
  const t = locale === 'ar' ? AR : EN;
  const [split, setSplit] = useState(
    branch.rows.length ? branch.rows.some((r) => r.shift !== 'all') : SPLIT_BY_DEFAULT.test(branch.name)
  );
  const [draft, setDraft] = useState<Draft>(() =>
    Object.fromEntries(
      branch.rows.map((r) => [
        keyOf(r.station, r.shift),
        { primary: r.primaryEmployeeId, substitute: r.substituteEmployeeId ?? '' },
      ])
    )
  );
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error' | 'needPrimary'>('idle');
  const shifts: Shift[] = split ? ['morning', 'evening'] : ['all'];
  const set = (key: string, change: Partial<Draft[string]>) => {
    setState('idle');
    setDraft((d) => ({ ...d, [key]: { ...(d[key] ?? { primary: '', substitute: '' }), ...change } }));
  };

  async function save() {
    const rows = STATIONS.flatMap((station) =>
      shifts.map((shift) => ({ station, shift, ...(draft[keyOf(station, shift)] ?? { primary: '', substitute: '' }) }))
    );
    if (rows.some((r) => !r.primary && r.substitute)) return setState('needPrimary');
    setState('saving');
    const ok = await fetch('/api/kpi/v2/responsibilities', {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        branchId: branch.id,
        rows: rows
          .filter((r) => r.primary)
          .map((r) => ({
            station: r.station,
            shift: r.shift,
            primaryEmployeeId: r.primary,
            substituteEmployeeId: r.substitute || null,
          })),
      }),
    }).then(
      (r) => r.ok,
      () => false
    );
    if (ok) await onSaved();
    setState(ok ? 'saved' : 'error');
  }

  const chosen = new Set(Object.values(draft).flatMap((d) => [d.primary, d.substitute]));
  const photosOff = branch.people.some((p) => chosen.has(p.id) && !p.photos);
  const picker = (label: string, name: string, value: string, onChange: (v: string) => void) => (
    <label className="block min-w-0">
      <span className="mb-1 block text-xs font-semibold text-app-muted">{label}</span>
      <select
        aria-label={name}
        value={value}
        disabled={!branch.canEdit || state === 'saving'}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-12 w-full rounded-xl border border-gray-200 bg-white px-3 text-base text-app-primary disabled:opacity-60 dark:border-ios-dark-separator dark:bg-ios-dark-elevated"
      >
        <option value="">{t.none}</option>
        {[false, true].map((other) => {
          const people = branch.people.filter((p) => p.otherBranch === other);
          return people.length ? (
            <optgroup key={String(other)} label={other ? t.others : t.here}>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.photos ? p.name : `${p.name} (${t.photosOff})`}
                </option>
              ))}
            </optgroup>
          ) : null;
        })}
      </select>
    </label>
  );
  return (
    <section className={`space-y-4 p-4 ${CARD}`}>
      <div>
        <h2 className="text-lg font-bold text-app-primary">{branch.name}</h2>
        <p className="text-sm text-app-muted">
          {t.manager}: <span className="font-semibold text-app-primary">{branch.manager?.name ?? t.none}</span>
          {branch.manager ? ` (${branch.manager.source === 'hrm' ? t.managerHrm : t.managerApp})` : ''}
        </p>
      </div>
      <label className="flex min-h-11 items-center gap-3 text-sm font-semibold text-app-primary">
        <input
          type="checkbox"
          checked={split}
          disabled={!branch.canEdit || state === 'saving'}
          onChange={(e) => {
            setState('idle');
            setSplit(e.target.checked);
          }}
          className="h-5 w-5 shrink-0"
        />
        {t.split}
      </label>
      {shifts.map((shift) => (
        <div key={shift} className="space-y-3 border-t border-gray-200 pt-3 dark:border-ios-dark-separator">
          {split ? <h3 className="font-bold text-app-primary">{t.shifts[shift]}</h3> : null}
          {STATIONS.map((station) => {
            const key = keyOf(station, shift);
            const name = `${branch.name} · ${t.shifts[shift]} · ${t.stations[station]}`;
            return (
              <div key={station} className="space-y-2">
                <p className="text-sm font-semibold text-app-primary">{t.stations[station]}</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {picker(t.primary, `${name} · ${t.primary}`, draft[key]?.primary ?? '', (primary) => set(key, { primary }))}
                  {picker(t.substitute, `${name} · ${t.substitute}`, draft[key]?.substitute ?? '', (substitute) =>
                    set(key, { substitute })
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ))}
      {photosOff ? <p className="text-xs leading-relaxed text-app-muted">{t.photoHint}</p> : null}
      {branch.canEdit ? (
        <button
          type="button"
          disabled={state === 'saving'}
          onClick={() => void save()}
          className="min-h-12 w-full rounded-xl bg-ios-blue font-semibold text-white touch-manipulation disabled:opacity-60"
        >
          {state === 'saving' ? t.saving : t.save}
        </button>
      ) : null}
      {state === 'saved' ? (
        <p role="status" className="text-sm font-medium text-green-700 dark:text-green-400">
          {t.saved}
        </p>
      ) : null}
      {state === 'error' || state === 'needPrimary' ? (
        <p role="alert" className="text-sm text-red-600">
          {state === 'error' ? t.saveError : t.needPrimary}
        </p>
      ) : null}
    </section>
  );
}
