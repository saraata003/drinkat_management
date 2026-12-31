'use client';

import { useEffect, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import type { KpiV2Minimums, MinimumGroup } from '@/lib/kpi-v2-minimums';

const TEXT = {
  ar: {
    minimums: 'الحدود الدنيا للتقييم',
    minimumsNote: 'أقل عدد يكفي لإصدار علامة نهائية. من داوم أيامًا أقل من الشهر الكامل يُطلب منه أقل بنفس النسبة.',
    groups: { barista: 'باريستا', kitchen: 'مطبخ', leader: 'مدير فرع', area: 'فرع أو شفت أو محطة' },
    fields: { tasks: 'مهام', reviews: 'فحوصات مراجَعة', violations: 'مخالفات' },
    fullDays: 'أيام العمل في الشهر الكامل',
    floor: 'لا يقل عن (مهام أو فحوصات)',
    stations: 'محطات أسئلة الفحص',
    stationsNote: 'المخالفة تأخذ محطتها من هنا، وليس من نص السؤال. بدون اختيار تُحسب على الفرع كله.',
    all: 'كل أسئلة النموذج',
    whole: 'الفرع كله',
    choose: 'اختر للكل',
    names: { barista: 'باريستا', kitchen: 'مطبخ' },
    linked: 'محددة',
    save: 'حفظ',
    saved: 'تم الحفظ. تظهر في الحساب القادم.',
    error: 'لم يُحفظ التغيير. تأكد أن الأرقام صحيحة وحاول مرة ثانية.',
  },
  en: {
    minimums: 'Minimum evidence',
    minimumsNote: 'The least needed for a final score. Somebody who worked part of the month needs proportionally less.',
    groups: { barista: 'Barista', kitchen: 'Kitchen', leader: 'Branch manager', area: 'Branch, shift or station' },
    fields: { tasks: 'Tasks', reviews: 'Reviewed checks', violations: 'Violations' },
    fullDays: 'Work days in a full month',
    floor: 'Never less than (tasks or checks)',
    stations: 'Stations of inspection questions',
    stationsNote: 'A violation takes its station from here, not from the wording. Without a choice it counts on the whole branch.',
    all: 'Every question of the form',
    whole: 'Whole branch',
    choose: 'Choose for all',
    names: { barista: 'Barista', kitchen: 'Kitchen' },
    linked: 'set',
    save: 'Save',
    saved: 'Saved. Shown after the next calculation.',
    error: 'The change was not saved. Check the numbers and try again.',
  },
} as const;

const CARD = 'rounded-2xl border border-gray-200 bg-white dark:border-ios-dark-separator dark:bg-ios-dark-elevated';
const INPUT =
  'min-h-12 w-full rounded-xl border border-gray-200 bg-white px-3 text-base text-app-primary disabled:opacity-50 dark:border-ios-dark-separator dark:bg-ios-dark-elevated';
const SAVE = 'min-h-12 w-full rounded-xl bg-gray-900 text-base font-semibold text-white touch-manipulation disabled:opacity-50 dark:bg-white dark:text-gray-900';

type Outcome = 'saved' | 'error' | null;
const put = (url: string, body: object) =>
  fetch(url, {
    method: 'PUT',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then(
    (r): Outcome => (r.ok ? 'saved' : 'error'),
    (): Outcome => 'error'
  );

function Note({ outcome }: { outcome: Outcome }) {
  const { locale } = useLanguage();
  if (!outcome) return null;
  return (
    <p role={outcome === 'error' ? 'alert' : 'status'} className={`text-sm ${outcome === 'error' ? 'text-red-600' : 'text-app-primary'}`}>
      {TEXT[locale][outcome]}
    </p>
  );
}

function NumberField({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-xs text-app-muted">{label}</span>
      <input
        type="number"
        inputMode="numeric"
        min={1}
        value={value || ''}
        onChange={(e) => onChange(Math.trunc(Number(e.target.value)))}
        className={`${INPUT} tabular-nums`}
      />
    </label>
  );
}

function Minimums() {
  const { locale } = useLanguage();
  const t = TEXT[locale];
  const [value, setValue] = useState<KpiV2Minimums | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  useEffect(() => {
    fetch('/api/kpi/v2/minimums', { credentials: 'include', cache: 'no-store' })
      .then(async (r) => setValue(r.ok ? await r.json() : null))
      .catch(() => {});
  }, []);
  if (!value) return null;
  const change = (next: KpiV2Minimums) => {
    setValue(next);
    setOutcome(null);
  };
  return (
    <details className={CARD}>
      <summary className="flex min-h-14 cursor-pointer items-center px-4 font-semibold text-app-primary">{t.minimums}</summary>
      <div className="space-y-4 px-4 pb-4">
        <p className="text-sm leading-relaxed text-app-muted">{t.minimumsNote}</p>
        {(Object.keys(t.groups) as MinimumGroup[]).map((g) => (
          <fieldset key={g}>
            <legend className="mb-1 text-sm font-semibold text-app-primary">{t.groups[g]}</legend>
            <div className="grid grid-cols-3 items-end gap-2">
              {(['tasks', 'reviews', 'violations'] as const).map((f) => (
                <NumberField
                  key={f}
                  label={t.fields[f]}
                  value={value.groups[g][f]}
                  onChange={(n) => change({ ...value, groups: { ...value.groups, [g]: { ...value.groups[g], [f]: n } } })}
                />
              ))}
            </div>
          </fieldset>
        ))}
        <div className="grid grid-cols-2 items-end gap-2">
          <NumberField label={t.fullDays} value={value.fullDays} onChange={(fullDays) => change({ ...value, fullDays })} />
          <NumberField label={t.floor} value={value.floor} onChange={(floor) => change({ ...value, floor })} />
        </div>
        <Note outcome={outcome} />
        <button
          type="button"
          disabled={busy}
          className={SAVE}
          onClick={async () => {
            setBusy(true);
            setOutcome(await put('/api/kpi/v2/minimums', value));
            setBusy(false);
          }}
        >
          {t.save}
        </button>
      </div>
    </details>
  );
}

type Station = 'barista' | 'kitchen';
type Form = { id: string; title: string; questions: { key: string; label: string; stationId: Station | null }[] };

function FormStations({ form }: { form: Form }) {
  const { locale } = useLanguage();
  const t = TEXT[locale];
  const [questions, setQuestions] = useState(form.questions);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const set = (stationId: Station | null, key?: string) => {
    setQuestions(questions.map((q) => (!key || q.key === key ? { ...q, stationId } : q)));
    setOutcome(null);
  };
  const options = (
    <>
      <option value="none">{t.whole}</option>
      <option value="barista">{t.names.barista}</option>
      <option value="kitchen">{t.names.kitchen}</option>
    </>
  );
  const read = (value: string) => (value === 'none' ? null : (value as Station));
  return (
    <details className="border-t border-gray-200 dark:border-ios-dark-separator">
      <summary className="flex min-h-12 cursor-pointer items-center justify-between gap-3 px-4 py-2 text-sm font-semibold text-app-primary">
        <bdi>{form.title}</bdi>
        <span className="shrink-0 text-xs font-normal text-app-muted">
          {t.linked} <bdi className="tabular-nums">{questions.filter((q) => q.stationId).length}/{questions.length}</bdi>
        </span>
      </summary>
      <div className="space-y-3 px-4 pb-4">
        <label className="block">
          <span className="mb-1 block text-sm font-semibold text-app-primary">{t.all}</span>
          <select value="" onChange={(e) => set(read(e.target.value))} className={INPUT}>
            <option value="" disabled>
              {t.choose}
            </option>
            {options}
          </select>
        </label>
        {questions.map((q) => (
          <label key={q.key} className="block">
            <span className="mb-1 block text-sm text-app-primary">
              <bdi>{q.label}</bdi>
            </span>
            <select value={q.stationId ?? 'none'} onChange={(e) => set(read(e.target.value), q.key)} className={INPUT}>
              {options}
            </select>
          </label>
        ))}
        <Note outcome={outcome} />
        <button
          type="button"
          disabled={busy}
          className={SAVE}
          onClick={async () => {
            setBusy(true);
            setOutcome(
              await put('/api/kpi/v2/question-stations', {
                templateId: form.id,
                stations: Object.fromEntries(questions.map((q) => [q.key, q.stationId])),
              })
            );
            setBusy(false);
          }}
        >
          {t.save}
        </button>
      </div>
    </details>
  );
}

function QuestionStations() {
  const { locale } = useLanguage();
  const t = TEXT[locale];
  const [forms, setForms] = useState<Form[]>([]);
  useEffect(() => {
    fetch('/api/kpi/v2/question-stations', { credentials: 'include', cache: 'no-store' })
      .then(async (r) => setForms(r.ok ? ((await r.json()) as { forms: Form[] }).forms : []))
      .catch(() => {});
  }, []);
  if (!forms.length) return null;
  return (
    <details className={CARD}>
      <summary className="flex min-h-14 cursor-pointer items-center px-4 font-semibold text-app-primary">{t.stations}</summary>
      <p className="px-4 pb-3 text-sm leading-relaxed text-app-muted">{t.stationsNote}</p>
      {forms.map((f) => (
        <FormStations key={f.id} form={f} />
      ))}
    </details>
  );
}

/** Shown only to people the API lets in: the owner and HR reviewers. */
export function RuleSettings() {
  return (
    <section className="space-y-2">
      <Minimums />
      <QuestionStations />
    </section>
  );
}
