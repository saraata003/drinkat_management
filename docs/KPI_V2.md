# KPI v2 (draft for review)

Separate results for branches, employees and leaders. Formula version `2027.1-draft`. Nothing here is live: v2 stays off until `KPI_V2_ENABLED=1` is set, and it never feeds pay, bonuses, deductions or warnings.

Code: `src/lib/kpi-v2-engine.ts` (rules, pure), `kpi-v2-duty.ts` (HRM data), `kpi-v2-data.ts` (loading and storage). Tests: `npm run verify:kpi-v2`.

## Rules

- **Scope** comes from the schedule. Aimed at nobody in particular: `branch`. A named employee or a staff role: `employee`. A manager or assistant manager: `leader`.
- **A branch task counts once**, on the branch. The person who did it is recorded in `sharedTasksPerformed`, not scored. Colleagues are untouched.
- **Automatic distribution:** `distributeEmployeeTasks` gives five per-shift measurements (coffee calibration, shot weight, portafilter dose, water TDS, grill temperature) one owner among the people on shift. It is tested but not called yet, because it needs HRM shifts. The owner must be stored before the window opens; a miss without a stored owner stays with the branch.
- **A task enters only after its due time**, even when it was submitted early.
- **Closed branch days** are left out. Personal tasks are also left out on leave, holidays, days off, and when the shift covers less than one hour of the window. A night shift belongs to the day it starts.
- **One mistake, one effect:** a rejected photo sent on time counts as on time and lowers quality only. A problem reported again while the first report is open is one violation.
- **Waiting for QC** is neither approved nor rejected.
- **HR notes are not in v2**, so the HR system can use them without counting them twice.
- **Critical violations** are listed in `criticalAlerts` whatever the score is.

## Formula

| Component | Weight | Measure | Minimum evidence |
| --- | --- | --- | --- |
| `on_time_execution` | 50 | sent on time / required | 10 tasks |
| `approved_quality` | 30 | average quality of checks QC reviewed | 10 checks |
| `issue_resolution` | 20 | issues resolved within their time limit / issues due | 3 issues |

A photo is 100 when QC approves it and 0 when QC rejects it. The AI score is not used. An inspection takes its weighted answers. A component below its minimum is left out and its weight is shared by the others.

The weights are the specified branch formula. Employees and leaders reuse them until they have their own. The minimums are a proposal.

## API

Same key and header as v1. Whole months only.

```
GET /api/integrations/hr/kpi/v2?period=2027-01[&scope=branch|employee|leader][&branchId=][&subjectId=]
GET /api/integrations/hr/kpi/v2/tasks?period=2027-01&branchId=...[&limit=500][&cursor=]
```

The first returns the latest stored revision of each result. The second lists the tasks behind a branch month, read live; follow `nextCursor` until it is `null`.

| Field | Meaning |
| --- | --- |
| `apiVersion` / `formulaVersion` | shape of the response / rules of the calculation |
| `resultId` | `scope:subjectId:period`, stable |
| `periodStart`, `periodEnd` | inclusive dates, Asia/Amman |
| `track` | `official` from 1/1/2027, `archive` before |
| `score` | final score, or `null` |
| `preliminaryScore` | number so far when not final; keep it out of averages |
| `reasonCode` | see below |
| `counts` | required, completed, completedOnTime, completedLate, missed, reviewed, approved, rejected, pendingQc, notDueYet, excluded |
| `evidenceCoverage` | share of the formula with enough evidence, share of checks reviewed, share of duty days known |
| `responsibilityPeriods` | who led the branch and when, with the branch score for those days only |
| `revision` | goes up when the result changes |
| `generatedAt`, `dataThrough` | when it was calculated, and up to which moment |
| `taskOccurrenceId` | in `/tasks` and alerts; the same task on the same day always has the same id |

| `reasonCode` | Meaning |
| --- | --- |
| `OK` | final. A score of 0 here is a real zero |
| `NO_TASKS` | nothing was required |
| `AWAITING_REVIEW` | the month ended, QC has not finished |
| `INCOMPLETE` | month still running, too little evidence, or duty days missing |
| `SOURCE_UNAVAILABLE` | HRM did not answer (also HTTP 503 when v2 is off) |
| `HRM_NOT_LINKED` | the HRM is not connected yet |

While a month runs, its row is replaced. After it ends, every revision is kept, so a late review or a formula change can be traced. Cron recalculates this month and last month hourly.

API v1 is for display and comparison only.

## What the HRM must send

Read by `loadDutySnapshot`, which returns `not_linked` until the HRM API and its field names exist:

- per employee and day: working, leave, holiday or not scheduled; branch; job group; published shift start and end
- per branch and day: open or closed
- per leader: branch, from, to

## Before switching on

1. The owner approves the formula, the minimums, and the employee and leader weights.
2. The HRM API is linked, owners are stored ahead of each window, and leave and closures are checked on real days.
3. `prisma/migrations/0030_kpi_v2_results.sql` is applied. It only adds one table.
4. `KPI_V2_ENABLED=1` is set, on staging first.

To switch off, remove `KPI_V2_ENABLED`. The KPI page and v1 go back to how they are today.
