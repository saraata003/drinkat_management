'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { RuleSettings } from '@/components/qc-ops/KpiV2Rules';
import { EmployeeSettings } from '@/components/qc-ops/KpiV2Settings';
import type { KpiGap, KpiReasonCode, KpiScope } from '@/lib/kpi-v2-engine';
import type { StoredKpiV2 } from '@/lib/kpi-v2-data';
import type { HrmSync } from '@/lib/kpi-v2-hrm-client';

type Row = StoredKpiV2 & { name: string; branchName: string };
type Payload = {
  period: string;
  view: 'organization' | 'branch' | 'self';
  admin: boolean;
  sync: HrmSync | null;
  results: Row[];
};
type Level = 'company' | 'branch' | 'shift' | 'station' | 'person';

const AR = {
  title: 'الأداء التشغيلي',
  tabNew: 'الحساب الجديد',
  tabOld: 'أرشيف الحساب السابق',
  draft: 'للمتابعة والمراجعة. غير مربوط بالراتب أو المكافآت أو الخصومات أو الإنذارات.',
  archive: 'الحساب الرسمي يبدأ من 1/1/2027. ما قبله أرشيف في الحساب السابق.',
  previousMonth: 'الشهر السابق',
  nextMonth: 'الشهر التالي',
  responsibilities: 'مسؤوليات المحطات',
  levels: { company: 'الشركة', branch: 'الفروع', shift: 'الشفتات', station: 'المحطات', person: 'الأفراد' },
  company: 'أداء الشركة',
  shifts: { morning: 'الشفت الصباحي', evening: 'الشفت المسائي' },
  stations: { barista: 'محطة الباريستا', kitchen: 'محطة المطبخ' },
  leaders: 'مدراء الفروع',
  employees: 'الموظفون',
  reasons: {
    OK: 'نتيجة نهائية',
    NO_TASKS: 'لا مهام في هذه الفترة',
    AWAITING_REVIEW: 'بانتظار مراجعة الجودة',
    INCOMPLETE: 'بيانات غير كافية',
    SOURCE_UNAVAILABLE: 'الـHR غير متصل، آخر نتيجة محفوظة',
    HRM_NOT_LINKED: 'بيانات غير كافية',
  },
  partsReady: 'أجزاء QC مكتملة',
  finalInHr: 'علامة الموظف النهائية تُحسب في نظام الـHR. نظام QC يعطي هذين الجزأين (60%)، والـHR يضيف الأداء الفردي والانضباط (40%).',
  managerFinalInHr: 'علامة المدير النهائية تُحسب في نظام الـHR من هذه الأجزاء الثلاثة.',
  short: { ownTasks: 'المهام', stationQuality: 'المحطة', branchQuality: 'الفرع', teamFollowUp: 'الفريق', correctiveActions: 'المخالفات' },
  notRated: 'لا يخضع للتقييم، وعمله محسوب على الفرع',
  gapsTitle: 'سبب عدم اكتمال النتيجة',
  gaps: {
    PERIOD_RUNNING: 'الشهر لم ينتهِ بعد',
    NO_PUBLISHED_SHIFT: 'لا يوجد شفت منشور له في الـHR',
    DUTY_UNKNOWN: 'أيام بدون بيانات دوام من الـHR',
    FEW_TASKS: 'عدد المهام أقل من الحد الأدنى',
    FEW_REVIEWED: 'عدد الفحوصات المراجَعة أقل من الحد الأدنى',
    AWAITING_REVIEW: 'فحوصات بانتظار مراجعة الجودة، ولا تخفض العلامة',
    STATION_UNKNOWN: 'محطة الموظف غير محددة',
    NO_TASKS_ASSIGNED: 'لم تُسند له مهام شخصية هذا الشهر',
    NO_STATION_TASKS: 'لا توجد مهام على محطته خلال شفتاته',
    NO_RESPONSIBILITY_PERIOD: 'لا توجد فترة مسؤولية مسجّلة للمدير في الـHR',
    KPI_UNDECIDED: 'نوع الدوام غير محدد في الـHR، فلا نعرف إذا كان يخضع للتقييم',
    SOURCE_UNAVAILABLE: 'تعذّر الاتصال بالـHR',
    HRM_NOT_LINKED: 'الـHR غير مربوط بعد',
  },
  parts: {
    ownTasks: 'تنفيذ مهامه الشخصية',
    stationQuality: 'جودة محطته خلال شفتاته',
    branchQuality: 'جودة الفرع',
    teamFollowUp: 'توزيع المسؤوليات ومتابعة الفريق',
    correctiveActions: 'معالجة المخالفات',
  },
  noViolations: 'لا توجد مخالفات كافية للحكم، ووزنه موزّع على الباقي',
  components: {
    on_time_execution: 'التنفيذ بالموعد',
    approved_quality: 'جودة الفحوصات المراجَعة',
    issue_resolution: 'معالجة المخالفات ضمن المهلة',
    distribution: 'مهام لها مسؤول محدد',
  },
  evidence: 'من',
  notCounted: {
    not_applicable: 'لا ينطبق هذا الشهر، ووزنه موزّع على الباقي',
    awaiting: 'بانتظار مراجعة أو مهلة لم تنتهِ، ولا يخفض العلامة',
    missing: 'بيانات ناقصة من الـHR',
    too_few: 'أقل من الحد الأدنى، لم يُحتسب',
  },
  minimum: 'الحد الأدنى',
  violationsTitle: 'المخالفات',
  violations: {
    fixed_in_time: 'عولجت ضمن المهلة',
    fixed_late: 'عولجت متأخرة',
    overdue: 'مفتوحة وانتهت مهلتها',
    within_deadline: 'مفتوحة ضمن المهلة، لا تُحتسب',
  },
  calibration: 'من 1 إلى 14/1/2027 مرحلة مراقبة ومعايرة، ولا يُبنى عليها أي إجراء.',
  counts: {
    required: 'المطلوبة',
    completed: 'المنجزة',
    completedLate: 'المتأخرة',
    missed: 'غير المنجزة',
    rejected: 'المرفوضة',
    pendingQc: 'المعلّقة',
    notDueYet: 'لم يحن وقتها',
    notApplicable: 'لا تنطبق',
    dutyUnknown: 'دوام ناقص',
  },
  tasks: 'عرض المهام',
  hideTasks: 'إخفاء المهام',
  owner: 'المسؤول',
  nobody: 'بدون مسؤول، على الفرع',
  doneBy: 'نفّذها',
  states: {
    approved: 'مقبولة',
    rejected: 'مرفوضة',
    pending: 'بانتظار المراجعة',
    missed: 'لم تُنفّذ',
    late: 'متأخرة',
  },
  excluded: {
    NOT_DUE_YET: 'لم يحن وقتها',
    BRANCH_CLOSED: 'الفرع مغلق',
    ON_LEAVE: 'إجازة، لا تُحتسب',
    HOLIDAY: 'عطلة، لا تُحتسب',
    NOT_SCHEDULED: 'ليس على رأس عمله، لا تُحتسب',
    OUTSIDE_SHIFT: 'خارج الشفت، لا تُحتسب',
    DUTY_UNKNOWN: 'بيانات الدوام ناقصة، لا تُحتسب',
  },
  movedFrom: 'انتقلت من',
  first: 'أحدث 300 مهمة من أصل',
  critical: 'مخالفات حرجة',
  open: 'مفتوحة',
  closed: 'مغلقة',
  shared: 'مهام ساهم في تنفيذها',
  sharedNote: 'مسجّلة باسمه، وتُحسب على الفرع والمحطة.',
  responsibility: 'فترات المسؤولية',
  empty: 'لا توجد نتائج لهذا الشهر.',
  error: 'تعذّر تحميل النتائج. حاول مرة ثانية.',
  loading: 'جارٍ التحميل…',
  through: 'البيانات حتى',
  revision: 'الإصدار',
  formula: 'معادلة',
  sync: {
    title: 'الربط مع الـHR',
    linked: 'متصل',
    not_linked: 'غير مربوط',
    unavailable: 'الاتصال مقطوع، والنتائج السابقة محفوظة',
    never: 'لم تتم أي مزامنة ناجحة بعد',
    last: 'آخر مزامنة ناجحة',
    people: 'موظفون مربوطون',
    branches: 'فروع مربوطة',
    onDuty: 'أيام دوام منشورة',
    types: 'نوع الدوام محدد',
    stations: 'المحطة محددة',
    noShifts: 'لا توجد شفتات منشورة في الـHR لهذه الفترة، لذلك لا يمكن تقييم الموظفين.',
  },
};
const EN: typeof AR = {
  title: 'Operational performance',
  tabNew: 'New calculation',
  tabOld: 'Previous, archive',
  draft: 'For follow-up and review. Not linked to pay, bonuses, deductions or warnings.',
  archive: 'The official calculation starts on 1/1/2027. Earlier months are in the archive.',
  previousMonth: 'Previous month',
  nextMonth: 'Next month',
  responsibilities: 'Station responsibilities',
  levels: { company: 'Company', branch: 'Branches', shift: 'Shifts', station: 'Stations', person: 'People' },
  company: 'Company performance',
  shifts: { morning: 'Morning shift', evening: 'Evening shift' },
  stations: { barista: 'Barista station', kitchen: 'Kitchen station' },
  leaders: 'Branch managers',
  employees: 'Employees',
  reasons: {
    OK: 'Final result',
    NO_TASKS: 'No tasks in this period',
    AWAITING_REVIEW: 'Awaiting QC review',
    INCOMPLETE: 'Insufficient Data',
    SOURCE_UNAVAILABLE: 'HR not reachable, last result kept',
    HRM_NOT_LINKED: 'Insufficient Data',
  },
  partsReady: 'QC parts ready',
  finalInHr: 'The final employee score is calculated in the HR system. QC gives these two parts (60%), and HR adds individual performance and discipline (40%).',
  managerFinalInHr: 'The final manager score is calculated in the HR system from these three parts.',
  short: { ownTasks: 'Tasks', stationQuality: 'Station', branchQuality: 'Branch', teamFollowUp: 'Team', correctiveActions: 'Violations' },
  notRated: 'Not rated, work counts on the branch',
  gapsTitle: 'Why the result is not complete',
  gaps: {
    PERIOD_RUNNING: 'The month has not ended',
    NO_PUBLISHED_SHIFT: 'No published shift in HR',
    DUTY_UNKNOWN: 'Days without duty data from HR',
    FEW_TASKS: 'Fewer tasks than the minimum',
    FEW_REVIEWED: 'Fewer reviewed checks than the minimum',
    AWAITING_REVIEW: 'Checks awaiting QC review. They do not lower the score',
    STATION_UNKNOWN: 'The station is not set',
    NO_TASKS_ASSIGNED: 'No personal tasks were assigned this month',
    NO_STATION_TASKS: 'No tasks at their station during their shifts',
    NO_RESPONSIBILITY_PERIOD: 'HR has no responsibility period for this manager',
    KPI_UNDECIDED: 'HR has not said if they are full time, so it is not known if they are rated',
    SOURCE_UNAVAILABLE: 'HR could not be reached',
    HRM_NOT_LINKED: 'HR is not linked yet',
  },
  parts: {
    ownTasks: 'Own tasks carried out',
    stationQuality: 'Station quality during shifts',
    branchQuality: 'Branch quality',
    teamFollowUp: 'Sharing out work and team follow-up',
    correctiveActions: 'Violations dealt with',
  },
  noViolations: 'Too few violations to judge, weight shared by the rest',
  components: {
    on_time_execution: 'Done on time',
    approved_quality: 'Quality of reviewed checks',
    issue_resolution: 'Violations resolved in time',
    distribution: 'Tasks with a named owner',
  },
  evidence: 'of',
  notCounted: {
    not_applicable: 'Does not apply this month, weight shared by the rest',
    awaiting: 'Waiting for a review or a time limit. Does not lower the score',
    missing: 'Data missing from HR',
    too_few: 'Below the minimum, not counted',
  },
  minimum: 'minimum',
  violationsTitle: 'Violations',
  violations: {
    fixed_in_time: 'Fixed in time',
    fixed_late: 'Fixed late',
    overdue: 'Open past the time limit',
    within_deadline: 'Open within the time limit, not counted',
  },
  calibration: '1 to 14 January 2027 is for observation and calibration. No action is based on it.',
  counts: {
    required: 'Required',
    completed: 'Done',
    completedLate: 'Late',
    missed: 'Not done',
    rejected: 'Rejected',
    pendingQc: 'Pending',
    notDueYet: 'Not due yet',
    notApplicable: 'Not applicable',
    dutyUnknown: 'No duty data',
  },
  tasks: 'Show tasks',
  hideTasks: 'Hide tasks',
  owner: 'Owner',
  nobody: 'No owner, counts on the branch',
  doneBy: 'Done by',
  states: { approved: 'Approved', rejected: 'Rejected', pending: 'Awaiting review', missed: 'Not done', late: 'Late' },
  excluded: {
    NOT_DUE_YET: 'Not due yet',
    BRANCH_CLOSED: 'Branch closed',
    ON_LEAVE: 'On leave, not counted',
    HOLIDAY: 'Holiday, not counted',
    NOT_SCHEDULED: 'Not on duty, not counted',
    OUTSIDE_SHIFT: 'Outside the shift, not counted',
    DUTY_UNKNOWN: 'Duty data missing, not counted',
  },
  movedFrom: 'Moved from',
  first: 'Latest 300 tasks of',
  critical: 'Critical violations',
  open: 'Open',
  closed: 'Closed',
  shared: 'Tasks they helped with',
  sharedNote: 'Recorded under their name, scored on the branch and station.',
  responsibility: 'Responsibility periods',
  empty: 'No results for this month.',
  error: 'Results could not be loaded. Try again.',
  loading: 'Loading…',
  through: 'Data through',
  revision: 'Revision',
  formula: 'Formula',
  sync: {
    title: 'HR link',
    linked: 'Connected',
    not_linked: 'Not linked',
    unavailable: 'Connection lost, earlier results kept',
    never: 'No successful sync yet',
    last: 'Last successful sync',
    people: 'Linked people',
    branches: 'Linked branches',
    onDuty: 'Published duty days',
    types: 'With employment type',
    stations: 'With station',
    noShifts: 'HR has no published shifts for this period, so people cannot be rated.',
  },
};
const TEXT = { ar: AR, en: EN };

const LEVELS: Level[] = ['company', 'branch', 'shift', 'station', 'person'];
const START = '2027-01';
const CARD = 'rounded-2xl border border-gray-200 bg-white dark:border-ios-dark-separator dark:bg-ios-dark-elevated';
const levelOf = (scope: KpiScope): Level => (scope === 'employee' || scope === 'leader' ? 'person' : scope);

function currentMonth(): string {
  const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman', year: 'numeric', month: '2-digit' })
    .format(new Date())
    .slice(0, 7);
  return month < START ? START : month;
}

function shiftMonth(period: string, by: number): string {
  const [y, m] = period.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

const dateTime = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Amman', dateStyle: 'short', timeStyle: 'short' }).format(
    new Date(iso)
  );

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
  const [level, setLevel] = useState<Level | null>(null);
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

  const levels = LEVELS.filter((l) => data?.results.some((r) => levelOf(r.scope) === l));
  const shown = level && levels.includes(level) ? level : levels[0];
  const title = (r: Row) => {
    const [, part] = r.subjectId.split(':');
    if (r.scope === 'company') return t.company;
    if (r.scope === 'shift') return `${r.branchName} · ${t.shifts[part as 'morning']}`;
    if (r.scope === 'station') return `${r.branchName} · ${t.stations[part as 'barista']}`;
    return r.name;
  };
  const cards = (rows: Row[]) => (
    <ul className="space-y-2">
      {rows
        .map((row) => ({ row, name: title(row) }))
        .sort((a, b) => a.name.localeCompare(b.name, locale, { numeric: true }))
        .map(({ row, name }) => (
          <ResultCard
            key={row.resultId}
            row={row}
            name={name}
            startOpen={rows.length === 1}
            canList={person(row) || (row.scope !== 'company' && data?.view !== 'self')}
          />
        ))}
    </ul>
  );
  const rows = data?.results.filter((r) => levelOf(r.scope) === shown) ?? [];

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
          {data?.view === 'organization' ? <SyncCard sync={data.sync} /> : null}
          {data && data.view !== 'self' ? (
            <Link
              href="/dashboard/kpi/responsibilities"
              className={`flex min-h-12 items-center justify-between px-4 font-semibold text-app-primary touch-manipulation ${CARD}`}
            >
              {t.responsibilities}
              <svg viewBox="0 0 24 24" className="h-5 w-5 rotate-180 text-app-muted rtl:rotate-0" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path d="M15 5l-7 7 7 7" />
              </svg>
            </Link>
          ) : null}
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
          {period === START ? <p className="text-sm font-medium text-app-primary">{t.calibration}</p> : null}
          {period < START ? <p className="text-sm font-medium text-app-muted">{t.archive}</p> : null}
          {failed ? <p className="text-sm text-red-600">{t.error}</p> : null}
          {!data && !failed ? <p className="text-sm text-app-muted">{t.loading}</p> : null}
          {data && !data.results.length && period >= START ? <p className="text-sm text-app-muted">{t.empty}</p> : null}
          {levels.length > 1 ? (
            <div
              className="grid rounded-2xl bg-gray-100 p-1 dark:bg-ios-dark-fill"
              style={{ gridTemplateColumns: `repeat(${levels.length}, minmax(0, 1fr))` }}
              role="tablist"
            >
              {levels.map((l) => (
                <button
                  key={l}
                  type="button"
                  role="tab"
                  aria-selected={shown === l}
                  onClick={() => setLevel(l)}
                  className={`min-h-11 rounded-xl px-1 text-sm font-semibold touch-manipulation ${
                    shown === l ? 'bg-white text-app-primary shadow-sm dark:bg-ios-dark-elevated' : 'text-app-muted'
                  }`}
                >
                  {t.levels[l]}
                </button>
              ))}
            </div>
          ) : null}
          {shown === 'person'
            ? (['leader', 'employee'] as const).map((scope) => {
                const list = rows.filter((r) => r.scope === scope);
                return list.length ? (
                  <section key={scope} className="space-y-2">
                    <h2 className="text-base font-bold text-app-primary">{scope === 'leader' ? t.leaders : t.employees}</h2>
                    {cards(list)}
                  </section>
                ) : null;
              })
            : rows.length
              ? cards(rows)
              : null}
          {data?.admin ? <EmployeeSettings /> : null}
          {data?.admin ? <RuleSettings /> : null}
        </>
      )}
    </div>
  );
}

function SyncCard({ sync }: { sync: HrmSync | null }) {
  const { locale } = useLanguage();
  const t = TEXT[locale].sync;
  const state = sync?.state ?? 'not_linked';
  const c = sync?.counts;
  const facts = c
    ? ([
        [t.people, `${c.linkedPeople}/${c.people}`],
        [t.branches, `${c.linkedBranches}/${c.branches}`],
        [t.onDuty, String(c.onDutyDays)],
        [t.types, `${c.withEmploymentType}/${c.people}`],
        [t.stations, `${c.withStation}/${c.people}`],
      ] as const)
    : [];
  return (
    <section className={`space-y-2 p-4 text-sm ${CARD}`}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-bold text-app-primary">{t.title}</h2>
        <p className="flex items-center gap-2 font-semibold text-app-primary">
          <span
            aria-hidden="true"
            className={`h-2.5 w-2.5 shrink-0 rounded-full ${
              state === 'linked' ? 'bg-green-600' : state === 'unavailable' ? 'bg-red-600' : 'bg-gray-400'
            }`}
          />
          {t[state]}
        </p>
      </div>
      <p className="text-app-muted">
        {sync?.lastSuccessAt ? (
          <>
            {t.last}: <bdi className="tabular-nums">{dateTime(sync.lastSuccessAt)}</bdi>
          </>
        ) : (
          t.never
        )}
      </p>
      {facts.length ? (
        <dl className="space-y-1">
          {facts.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-3">
              <dt className="text-app-muted">{label}</dt>
              <dd className="font-semibold tabular-nums text-app-primary">
                <bdi>{value}</bdi>
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {c && !c.onDutyDays ? <p className="font-medium text-app-primary">{t.noShifts}</p> : null}
    </section>
  );
}

const person = (row: Row) => row.scope === 'employee' || row.scope === 'leader';

function ResultCard({ row, name, startOpen, canList }: { row: Row; name: string; startOpen: boolean; canList: boolean }) {
  const { locale } = useLanguage();
  const t = TEXT[locale];
  const [open, setOpen] = useState(startOpen);
  const [tasks, setTasks] = useState(false);
  const isPerson = person(row);
  const shown = row.score ?? row.preliminaryScore;
  const inHr = isPerson && row.rated;
  const reason = inHr && row.reasonCode === 'OK' ? t.partsReady : row.rated ? t.reasons[row.reasonCode as KpiReasonCode] : t.notRated;
  const gaps = row.rated && row.score == null ? (row.gaps ?? []) : [];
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
          <span className="block font-semibold text-app-primary">{name}</span>
          <span className="block text-xs text-app-muted">{isPerson ? `${row.branchName} · ${reason}` : reason}</span>
        </span>
        {inHr && row.parts ? (
          <span className="flex shrink-0 gap-4 text-center">
            {row.parts.map((p) => (
              <span key={p.key}>
                <span className={`block text-lg font-bold tabular-nums ${p.score == null ? 'text-app-muted' : 'text-app-primary'}`}>
                  {(p.counted ? p.score ?? p.preliminaryScore : null)?.toFixed(0) ?? '—'}
                </span>
                <span className="block text-xs text-app-muted">{t.short[p.key]}</span>
              </span>
            ))}
          </span>
        ) : (
          <span
            className={`shrink-0 text-2xl font-bold tabular-nums ${row.score == null ? 'text-app-muted' : 'text-app-primary'}`}
          >
            {shown == null ? '—' : shown.toFixed(0)}
          </span>
        )}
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
          {inHr ? <p className="text-app-muted">{row.scope === 'leader' ? t.managerFinalInHr : t.finalInHr}</p> : null}
          {gaps.length ? (
            <div className="rounded-xl bg-gray-50 p-3 dark:bg-ios-dark-fill">
              <p className="font-semibold text-app-primary">{t.gapsTitle}</p>
              <ul className="mt-1 space-y-0.5 text-app-muted">
                {gaps.map((g) => (
                  <li key={g}>{t.gaps[g as KpiGap]}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {row.parts ? (
            <ul className="space-y-3">
              {row.parts.map((p) => (
                <li key={p.key}>
                  <p className="flex items-baseline justify-between gap-3 font-semibold text-app-primary">
                    <span>
                      {t.parts[p.key]} <span className="font-normal text-app-muted">({p.weight}%)</span>
                    </span>
                    <span className="tabular-nums">
                      {(p.counted ? p.score ?? p.preliminaryScore : null)?.toFixed(0) ?? '—'}
                    </span>
                  </p>
                  {p.counted ? <Components list={p.components} t={t} /> : <p className="text-xs text-app-muted">{t.noViolations}</p>}
                </li>
              ))}
            </ul>
          ) : !isPerson ? (
            <Components list={row.components} t={t} weights />
          ) : null}
          {hasTasks ? (
            <dl className="grid grid-cols-3 gap-2 text-center">
              {(Object.keys(t.counts) as (keyof typeof t.counts)[]).map((k) => (
                <div key={k} className="rounded-xl bg-gray-50 px-1 py-2 dark:bg-ios-dark-fill">
                  <dd className="text-base font-bold tabular-nums text-app-primary">{row.counts[k] ?? 0}</dd>
                  <dt className="text-xs text-app-muted">{t.counts[k]}</dt>
                </div>
              ))}
            </dl>
          ) : null}
          {!isPerson && row.violations && Object.values(row.violations).some(Boolean) ? (
            <div>
              <p className="font-semibold text-app-primary">{t.violationsTitle}</p>
              <ul className="text-app-muted">
                {(Object.keys(t.violations) as (keyof typeof t.violations)[]).map((k) => (
                  <li key={k} className="flex justify-between gap-3">
                    <span>{t.violations[k]}</span>
                    <span className="tabular-nums">{row.violations[k]}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {row.sharedTasksPerformed?.completed ? (
            <p>
              <span className="font-semibold">{t.shared}: </span>
              <span className="font-bold tabular-nums">{row.sharedTasksPerformed.completed}</span>
              <span className="block text-xs text-app-muted">{t.sharedNote}</span>
            </p>
          ) : null}
          {row.scope === 'leader' && row.responsibilityPeriods.length ? (
            <div>
              <p className="font-semibold">{t.responsibility}</p>
              <ul>
                {row.responsibilityPeriods.map((p) => (
                  <li key={`${p.branchId}:${p.from}`} className="tabular-nums">
                    <bdi>
                      {p.from} – {p.to}
                    </bdi>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {canList && hasTasks ? (
            <button
              type="button"
              aria-expanded={tasks}
              onClick={() => setTasks(!tasks)}
              className="min-h-11 w-full rounded-xl border border-gray-200 font-semibold text-app-primary touch-manipulation dark:border-ios-dark-separator"
            >
              {tasks ? t.hideTasks : t.tasks}
            </button>
          ) : null}
          {tasks ? <Evidence row={row} /> : null}
          <p className="text-xs text-app-muted">
            {t.through} <bdi>{dateTime(row.dataThrough)}</bdi> · {t.formula} <bdi>{row.formulaVersion}</bdi> · {t.revision}{' '}
            {row.revision}
          </p>
        </div>
      ) : null}
    </li>
  );
}

function Components({ list, t, weights }: { list: Row['components']; t: typeof AR; weights?: boolean }) {
  return (
    <ul className="space-y-1">
      {list.map((c) => (
        <li key={c.key} className="flex items-baseline justify-between gap-3 text-app-muted">
          <span>
            {t.components[c.key]}
            {weights ? ` (${c.weight}%)` : ''}
            {!c.counted ? (
              <span className="block text-xs">
                {t.notCounted[c.state as keyof typeof t.notCounted]}
                {c.state === 'too_few' ? ` (${t.minimum} ${c.minimumEvidence})` : ''}
              </span>
            ) : null}
          </span>
          <span className="shrink-0 tabular-nums">
            {c.score == null ? '—' : c.score.toFixed(0)}{' '}
            <span className="text-xs">
              ({t.evidence} {c.evidenceCount})
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

type Task = {
  id: string;
  day: string;
  shift: 'morning' | 'evening';
  titleAr: string;
  titleEn: string;
  owner: string | null;
  doneBy: string | null;
  onTime: boolean | null;
  review: 'approved' | 'rejected' | 'pending' | null;
  excludedBecause: keyof typeof AR.excluded | null;
  transfer: { from: string | null; reason: string } | null;
};

function Evidence({ row }: { row: Row }) {
  const { locale } = useLanguage();
  const t = TEXT[locale];
  const [data, setData] = useState<{ total: number; tasks: Task[] } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const query = new URLSearchParams({ period: row.period, scope: row.scope, subjectId: row.subjectId });
    fetch(`/api/kpi/v2/evidence?${query}`, { credentials: 'include', cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        setData(await r.json());
      })
      .catch(() => setFailed(true));
  }, [row.period, row.scope, row.subjectId]);
  if (failed) return <p className="text-red-600">{t.error}</p>;
  if (!data) return <p className="text-app-muted">{t.loading}</p>;
  const stateOf = (x: Task) =>
    x.excludedBecause
      ? t.excluded[x.excludedBecause]
      : !x.review
        ? t.states.missed
        : x.onTime === false
          ? `${t.states[x.review]} · ${t.states.late}`
          : t.states[x.review];
  return (
    <div>
      {data.total > data.tasks.length ? (
        <p className="mb-1 text-xs text-app-muted">
          {t.first} {data.total}
        </p>
      ) : null}
      <ul className="divide-y divide-gray-200 dark:divide-ios-dark-separator">
        {data.tasks.map((x) => (
          <li key={x.id} className="py-2">
            <p className="flex items-baseline justify-between gap-3">
              <span className="font-semibold text-app-primary">{locale === 'ar' ? x.titleAr : x.titleEn}</span>
              <span className="shrink-0 text-xs text-app-primary">{stateOf(x)}</span>
            </p>
            <p className="text-xs text-app-muted">
              <bdi className="tabular-nums">{x.day}</bdi> · {t.shifts[x.shift]}
              {person(row) ? '' : ` · ${x.owner ? `${t.owner}: ${x.owner}` : t.nobody}`}
              {x.doneBy && x.doneBy !== x.owner ? ` · ${t.doneBy}: ${x.doneBy}` : ''}
              {x.transfer?.from ? ` · ${t.movedFrom} ${x.transfer.from}` : ''}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}
