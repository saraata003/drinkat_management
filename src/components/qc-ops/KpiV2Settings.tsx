'use client';

import { useEffect, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';

const TEXT = {
  ar: {
    settings: 'إعدادات الموظفين',
    settingsNote: 'إعدادات منفصلة، تغيير واحد لا يغيّر الباقي ولا يمس العقد أو الحساب. الشفت والبديل يتحددان من صفحة المسؤوليات.',
    test: 'حساب تجريبي',
    testNote: 'مستبعد من كل النتائج، وسجلاته محفوظة.',
    kpi: 'يخضع للتقييم',
    photo: 'مسؤول عن التصوير',
    station: 'المحطة',
    stations: { barista: 'باريستا', kitchen: 'مطبخ' },
    stationByHrm: 'حسب الـHR',
    yes: 'نعم',
    no: 'لا',
    states: { on: 'نعم', off: 'لا', unknown: 'غير محدد في الـHR' },
    byHand: 'اختيارك',
    byHrm: 'حسب الـHR',
    reset: 'رجّعه حسب الـHR',
    kpiNoPhoto: 'يُقيَّم على مهامه الشخصية غير المصوّرة. إذا ما تحددت له مهام، تظهر نتيجته «بيانات غير كافية».',
    photoNoKpi: 'يصوّر بدون تقييم شخصي، وعمله يُحسب على الفرع.',
    saveError: 'لم يُحفظ التغيير. حاول مرة ثانية.',
  },
  en: {
    settings: 'Employee settings',
    settingsNote: 'Separate settings. Changing one leaves the others, the contract and the account alone. Shifts and substitutes are set on the responsibilities page.',
    test: 'Test account',
    testNote: 'Left out of every result. Its records are kept.',
    kpi: 'Has a KPI',
    photo: 'Takes photos',
    station: 'Station',
    stations: { barista: 'Barista', kitchen: 'Kitchen' },
    stationByHrm: 'From HR',
    yes: 'Yes',
    no: 'No',
    states: { on: 'Yes', off: 'No', unknown: 'Not set in HR' },
    byHand: 'Your choice',
    byHrm: 'From HR',
    reset: 'Use HR setting',
    kpiNoPhoto: 'Rated on personal tasks without photos. With none set, the result shows Insufficient Data.',
    photoNoKpi: 'Takes photos without a personal score. The work counts on the branch.',
    saveError: 'The change was not saved. Try again.',
  },
} as const;

const CARD = 'rounded-2xl border border-gray-200 bg-white dark:border-ios-dark-separator dark:bg-ios-dark-elevated';

type Person = {
  id: string;
  name: string;
  branchName: string;
  kpi: 'on' | 'off' | 'unknown';
  source: 'manual' | 'hrm';
  photoTasks: boolean;
  leader: boolean;
  jobTitle: string | null;
  station: 'barista' | 'kitchen' | null;
  effectiveStation: 'barista' | 'kitchen' | null;
  testAccount: boolean;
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
export function EmployeeSettings() {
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
  const save = (employeeId: string, change: { enabled?: boolean | null; station?: string | null; testAccount?: boolean }) =>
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
          const summary = p.testAccount
            ? [t.test]
            : [
                `${t.kpi}: ${t.states[p.kpi]}`,
                `${t.photo}: ${p.photoTasks ? t.yes : t.no}`,
                p.effectiveStation && t.stations[p.effectiveStation],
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
                  <span className="block text-xs text-app-muted">{p.jobTitle ? `${p.branchName} · ${p.jobTitle}` : p.branchName}</span>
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
                    <Choice
                      label={t.station}
                      value={p.station}
                      fallback={t.stationByHrm}
                      options={Object.entries(t.stations)}
                      disabled={busy}
                      onChange={(station) => save(p.id, { station })}
                    />
                  )}
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-app-primary">{t.test}</p>
                      <p className="text-xs text-app-muted">{t.testNote}</p>
                    </div>
                    <Switch
                      label={`${t.test} · ${p.name}`}
                      on={p.testAccount}
                      disabled={busy}
                      onChange={() => save(p.id, { testAccount: !p.testAccount })}
                    />
                  </div>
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
