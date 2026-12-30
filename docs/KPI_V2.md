# KPI v2

Separate results for branches, employees and leaders. Formula version `2027.3`. The owner approved the rules for staging on 30/12/2026. Staging runs it since that day, with invented people only. Production does not: v2 stays off there until `KPI_V2_ENABLED=1` is set, and it never feeds pay, bonuses, deductions or warnings.

Code: `src/lib/kpi-v2-engine.ts` (rules, pure), `kpi-v2-hrm-client.ts` (reads the HRM), `kpi-v2-duty.ts` (duty data the rules use), `kpi-v2-data.ts` (loading and storage), `kpi-v2-hrm-feed.ts` (response for the HRM). Tests: `npm run verify:kpi-v2`, and `scripts/kpi-v2-scenarios.ts` against a real database (local copy or staging).

## Rules

- **Scope** comes from the schedule. Aimed at nobody in particular: `branch`. A named employee or a staff role: `employee`. A manager or assistant manager: `leader`.
- **A branch task counts once**, on the branch. The person who did it is recorded in `sharedTasksPerformed`, not scored. Colleagues are untouched.
- **Automatic distribution:** five per-shift measurements (coffee calibration, shot weight, portafilter dose, water TDS, grill temperature) get one owner. The hourly run picks among active staff whom the app already sends that task to and whose published shift covers at least an hour of the window, and evens out the load. Only staff with KPI on can own one, and their station has to match (`barista` or `kitchen`; the job title is used when the HRM sends no station; unknown falls back to the photo types they are assigned here). Calibration weighs 2 and a single reading 1; the person with the least weight per published hour gets the next task. The owner is stored before the window opens and is then fixed. If the shift changes before that, the owner changes too. With no owner, the task stays with the branch. When a colleague does it first, it counts on the branch and neither helps nor hurts the owner.
- **Who has a KPI.** Each person can be switched on or off on the KPI page (owner and HR reviewers), stored in `KpiV2EmployeeSetting`. It never touches their contract, account or photo tasks. Without a choice the HRM decides: active full-time staff are on, part-time are off, leaders are on, anything else is unknown. Off: `rated: false`, no named tasks, work counts on the branch. Unknown: `INCOMPLETE`, no named tasks. `Employee.employmentType` in this app is not used.
- **Three separate settings per person**, all on the KPI page. Changing one leaves the others alone.

  | Setting | Question | Stored in |
  | --- | --- | --- |
  | KPI enabled | is this person rated? | `KpiV2EmployeeSetting` |
  | Photo responsible | do they take photos? | `PhotoCheckEmployeeSetting`, the same switch as the Photo checks page |
  | Station and shift | which station (`barista`, `kitchen`) and shift (`morning` 8-14, `midday` 14-20, `night` 20-8)? | `KpiV2EmployeeAssignment` |

  Rated but not photo responsible: no named measurements, so the score is `INCOMPLETE` unless they have other personal tasks. Photo responsible but not rated: their photos count on the branch. A station chosen here replaces the HRM's. A chosen shift keeps only the published hours inside it and never adds a shift, so leave and days off still hold. Both affect only tasks whose window has not opened. While v2 is on, the cron job that switches photos on for full-time staff leaves people alone who were switched off by hand.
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

Each person's score is made of parts. Every part uses the table above on its own tasks, and all parts are needed: with one missing there is no number and the result is `INCOMPLETE`, never zero. Shares are percentages of what each person was given, so the number of photos sent does not matter.

| Person | Part | Weight | Measure |
| --- | --- | --- | --- |
| Staff | `personal` | 60 | tasks named to them |
| | `branchOnShift` | 40 | shared tasks whose window overlaps their shift by an hour or more, and issues opened during it. Issues assigned to them count in `personal` only |
| Leader | `branchQuality` | 50 | shared branch tasks on the days they were responsible |
| | `admin` | 30 | their own administrative tasks |
| | `teamFollowUp` | 20 | their team's named tasks and the branch's issues on those days |

The staff weights are the owner's. The leader parts are the owner's; their weights, the task difficulty and the minimums are a proposal.

**Start:** 1/1/2027. Earlier months are neither calculated nor stored.

## API

Same key and header as v1. Whole months only.

```
GET /api/integrations/hr/kpi/v2?period=2027-01[&branchId=]
GET /api/integrations/hr/kpi/v2/tasks?period=2027-01&branchId=...[&limit=500][&cursor=]
```

The first returns the latest stored results. The second lists the tasks behind a branch month, read live; follow `nextCursor` until it is `null`.

Top level: `apiVersion`, `formulaVersion`, `revision` (grows when any result in the answer changes), `generatedAt`, `period`, `periodStart`, `periodEnd`, `dataThrough` (the oldest among the results), `employees[]`, `branches[]`.

| `employees[]` | Meaning |
| --- | --- |
| `employeeId`, `name`, `role`, `employeeStatus`, `branch` | ids are this system's own |
| `resultId`, `revision` | `scope:employeeId:period`, stable; goes up when the result changes |
| `track` | `official` |
| `score` | final score, or `null` |
| `scoreStatus` | `published` final, `provisional` only `preliminaryScore`, `not_rated` neither |
| `preliminaryScore` | number so far; keep it out of averages |
| `evidenceCoverage` | 0-100, the weakest of: formula with enough evidence, checks QC reviewed, duty days known |
| `reasonCode` | see below |
| `rated` | `false` when KPI is off for the person: `score` is `null` and `reasonCode` is `NO_TASKS` |
| `weights` | weight of each part of `score`, or `null` |
| `quality.personal` | the person's own tasks (staff) |
| `quality.branchOnShift` | shared branch work during their shifts, the other part of `score` |
| `quality.leader` | the leader's own administrative tasks |
| `quality.branchQuality`, `quality.teamFollowUp` | the other two parts of a leader's score |
| `quality.branch` | the whole branch month, for context. Not used in the person's score |
| `comparison` | v1 score (`legacy`) next to v2 (`current`) |
| `responsibilityPeriods` | leaders: branch result for their own dates only. `startUnknown`: the HRM has no start date, so it counts from the start of the period |
| `criticalViolations` | listed whatever the score is, with `issueId` and `taskOccurrenceId` |

`branches[]` has `branchId`, `name`, `quality`, `criticalViolations`, `leaders[]` (`employeeId`, `from`, `to`) and `periods[]` (the branch result for each leader's dates).

Each quality block has `score`, `status` (same values as `scoreStatus`), `reasonCode`, `preliminaryScore`, `evidenceCoverage`, `required`, `done`, `reviewed`, `awaitingReview`, `late`, `missed` and `notDueYet`. In `/tasks`, `taskOccurrenceId` is stable: the same task on the same day always has the same id.

| `reasonCode` | Meaning |
| --- | --- |
| `OK` | final. A score of 0 here is a real zero |
| `NO_TASKS` | nothing was required |
| `AWAITING_REVIEW` | the month ended, QC has not finished |
| `INCOMPLETE` | month still running, too little evidence, or duty days missing |
| `SOURCE_UNAVAILABLE` | HRM did not answer and there is no earlier result (also HTTP 503 when v2 is off) |
| `HRM_NOT_LINKED` | the HRM is not connected yet |

When the HRM is down, results already stored stay as they are and `dataThrough` stops moving.

While a month runs, its row is replaced. After it ends, every revision is kept, so a late review or a formula change can be traced. Cron recalculates this month and last month hourly.

API v1 is for display and comparison only.

## What is read from the HRM

`GET {HRM_DUTY_API_URL}/api/integrations/qc/duty?from=&to=` with `X-API-Key: {HRM_DUTY_API_KEY}`, two calls an hour from cron. The task feed reads it too, at most once in five minutes per server instance.

| HRM | Used as |
| --- | --- |
| `on_duty` with `shiftStart`, `shiftEnd` | on shift; past midnight when `overnight` |
| `approved_leave`, `holiday` | left out |
| `weekly_off`, `not_scheduled`, `not_employed` | left out as not scheduled |
| `open: false` | branch closed, no branch tasks |
| `open: null`, an unknown status, an unlinked person | unknown: not judged, and the result stays `INCOMPLETE` |
| `responsibilities[]` | leader periods; `from: null` counts from the start of the period, `to: null` still responsible |

**Linking ids.** The HRM uses its own employee and branch ids. Save the links in `QcAppConfig` under `hrm_id_map:v1`:

```json
{ "employees": { "<HRM id>": "<id here>" }, "branches": { "<HRM id>": "<id here>" } }
```

An HRM id that equals an id here needs no link. Until a branch is linked, its results stay `INCOMPLETE`.

Optional fields per employee, asked for on 30/12/2026 and unknown until the HRM sends them: `employmentType` (`full_time`, `part_time`; any other value is unknown), `active`, `jobTitle` or `jobTitleKey`, `station`. A day can carry its own `station`.

## Before switching on

1. The owner approves the formula, the minimums, and the leader weights.
2. `HRM_DUTY_API_URL` and `HRM_DUTY_API_KEY` are set, ids are linked, and leave and closures are checked on real days.
3. `prisma/migrations/0030_kpi_v2_results.sql` and `0031_kpi_v2_assignment.sql` are applied. They only add four tables.
4. `KPI_V2_ENABLED=1` is set, on staging first.

To switch off, remove `KPI_V2_ENABLED`. The KPI page and v1 go back to how they are today.
