# KPI v2

Operational performance for the company, branches, shifts, stations and people. Formula version `2027.7`, from the owner's specification of 30/12/2026 and decisions of 31/12/2026. Staging runs it since that day, with invented people only. Production does not: v2 stays off there until `KPI_V2_ENABLED=1` is set, and it never feeds pay, bonuses, deductions or warnings.

Code: `src/lib/kpi-v2-engine.ts` (rules, pure), `kpi-v2-hrm-client.ts` (reads the HRM), `kpi-v2-duty.ts` (duty data the rules use), `kpi-v2-data.ts` (loading and storage), `kpi-v2-hrm-feed.ts` (response for the HRM). Tests: `npm run verify:kpi-v2`, and `scripts/kpi-v2-scenarios.ts` against a real database (local copy or staging), and `scripts/kpi-v2-scale.ts` for 500 employees.

## Rules

- **Scope** comes from the schedule. Aimed at nobody in particular: `branch`. A named employee or a staff role: `employee`. A manager or assistant manager: `leader`.
- **A branch task counts once**, on the branch. The person who did it is recorded in `sharedTasksPerformed`, not scored. Colleagues are untouched.
- **One task, one person.** `KpiV2Responsibility` (page `/dashboard/kpi/responsibilities`) names who answers for each station (`barista`, `kitchen`) in a branch, for all shifts or morning and evening apart, with a substitute. The hourly run gives each station task to the responsible person when their published shift covers at least an hour of the window, else to the substitute. Every move is kept in `KpiV2TaskTransfer` with its reason. Nobody on duty: the task stays with the branch. The owner is stored before the window opens and is then fixed; a shift or leave changed before that moves the task. Only that person gets the photo task and its reminders. When a colleague does it anyway, it counts on the branch and station and neither helps nor hurts the owner.
- **Stations with nobody named** keep the older rule: five per-shift measurements (coffee calibration, shot weight, portafilter dose, water TDS, grill temperature) are shared out evenly by difficulty per published hour among staff with KPI on, and the rest stay shared.
- **Shifts.** A published shift that starts 5:00-13:59 is morning, otherwise evening. After midnight still belongs to the shift it started in, also over a month boundary.
- **Who has a KPI.** Each person can be switched on or off on the KPI page (owner and HR reviewers), stored in `KpiV2EmployeeSetting`. Without a choice the HRM decides: active full-time staff are on, part-time are off, leaders are on, anything else is unknown. Off: `rated: false`, work counts on the branch. Unknown: `INCOMPLETE`. `Employee.employmentType` in this app is not used.
- **Separate settings per person.** Changing one leaves the others, the contract and the account alone.

  | Setting | Question | Stored in |
  | --- | --- | --- |
  | Account active | can they log in? | `Employee.status` |
  | KPI enabled | are they rated? | `KpiV2EmployeeSetting` |
  | Photo responsible | do they take photos? | `PhotoCheckEmployeeSetting`, as on the Photo checks page |
  | Station | which one, when the responsibilities page and the HRM do not say? | `KpiV2EmployeeAssignment.station` |
  | Test account | leave them out of every result? | `KpiV2EmployeeAssignment.testAccount`; names and emails starting with `test` or `demo` are left out by default |

  Managers and QC staff are not switched on for photos by cron while v2 is on, and nobody switched off by hand is switched back on.
- **A task enters only after its due time**, even when it was submitted early.
- **Closed branch days** are left out. On a person's score, tasks are also left out on leave, holidays, days off, and when the shift covers less than one hour of the window; the branch still needed them.
- **One mistake, one effect:** a rejected photo sent on time counts as on time and lowers quality only. A problem reported again while the first report is open is one violation.
- **Waiting for QC** is neither approved nor rejected, and never lowers a score. It only holds a final number while too few checks are reviewed.
- **A violation** reaches a person only through their station, during their published shift, or when their responsibility was approved in the issue (`employee_error`); then it is theirs alone. Its station id is fixed when it is raised, from the station chosen for the question (KPI page, `KpiV2QuestionStation`), never from wording. Without one it stays with the branch.
- **Every final score is the HRM's** (owner's decision, 31/12/2026), for employees and managers. QC supplies parts and stores and shows no total for a person. Staff: `ownTasks` and `stationQuality`, and the HRM adds individual performance and discipline. Managers: all three parts, and the HRM only adds them up. HR notes written in this app are not read.
- **A violation inside its time limit** is not judged: it is neither a failure nor a success until it is fixed or the limit passes. It counts as fixed when the branch reports it fixed, however long QC takes to verify. A reopened one is open again.
- **Not applicable is not missing.** Each component has a `state`: `counted`, `too_few`, `awaiting` (QC review, a window or a time limit still open), `missing` (the HRM has not sent duty data) or `not_applicable` (nothing to measure). Only what should have been there lowers `evidenceCoverage`.
- **On time and evidence quality are separate.** On time compares when it was sent with when it was due. Quality is QC's decision. Neither depends on when QC reviewed it.
- **1 to 14 January 2027** is for observation and calibration (`KPI_V2_CALIBRATION`). The days are calculated; no action may be based on them.
- **Critical violations** are listed in `criticalAlerts` whatever the score is.

## Formula

| Component | Weight | Measure | Minimum evidence |
| --- | --- | --- | --- |
| `on_time_execution` | 50 | sent on time / required | 10 tasks |
| `approved_quality` | 30 | average quality of checks QC reviewed | 10 checks |
| `issue_resolution` | 20 | issues resolved within their time limit / issues due | 3 issues |

A photo is 100 when QC approves it and 0 when QC rejects it. The AI score is not used. An inspection takes its weighted answers. A component below its minimum is left out and its weight is shared by the others.

The company, each branch, shift and station use this table on their own tasks. Each person's score is made of parts:

**Minimums** are set on the KPI page for barista, kitchen, branch manager, and branch/shift/station (`QcAppConfig` row `kpi_v2_minimums:v1`, with the last 50 changes). The tables show the defaults. A person's task and review minimums shrink with the days published for them: 22 days need the full number, 11 days half, never under 5. A manager's shrink with the share of the month they were responsible.

| Person | Part | Weight | Measure | Minimum |
| --- | --- | --- | --- | --- |
| Staff | from the HRM | 40 | individual performance and discipline | set there |
| | `ownTasks` | 30 | own tasks sent on time / required | 10 tasks |
| | `stationQuality` | 30 | their station during their shifts: reviewed quality 70, violations resolved in time 30 | 10 reviewed |
| Leader | `branchQuality` | 50 | reviewed quality of the branch on the days they were responsible | 10 reviewed |
| | `teamFollowUp` | 30 | tasks with a named owner 50, tasks done on time 50 | 10 tasks |
| | `correctiveActions` | 20 | violations resolved in time | 3; below that the weight is shared, so no violations is not a shortfall |

A part below its minimum has no score, never zero, and the HRM should make no final score without it. `gaps` names why: `PERIOD_RUNNING`, `NO_PUBLISHED_SHIFT`, `DUTY_UNKNOWN`, `FEW_TASKS`, `FEW_REVIEWED`, `AWAITING_REVIEW`, `STATION_UNKNOWN`, `NO_TASKS_ASSIGNED`, `NO_STATION_TASKS`, `NO_RESPONSIBILITY_PERIOD`, `KPI_UNDECIDED`, `SOURCE_UNAVAILABLE`, `HRM_NOT_LINKED`. The page shows these as Insufficient Data. Photos a manager sends are not part of their score.

The part weights are the owner's. The splits inside `stationQuality` and `teamFollowUp`, the minimums and the task difficulty are a proposal. How the HRM splits its 40 is open on that side.

**Start:** 1/1/2027. Earlier months are neither calculated nor stored.

## API

Same key and header as v1. Whole months only.

```
GET /api/integrations/hr/kpi/v2?period=2027-01[&branchId=]
GET /api/integrations/hr/kpi/v2/tasks?period=2027-01&branchId=...[&limit=500][&cursor=]
```

The first returns the latest stored results. The second lists the tasks behind a branch month, read live; follow `nextCursor` until it is `null`.

Top level: `apiVersion`, `formulaVersion`, `revision` (grows when any result in the answer changes), `generatedAt`, `period`, `periodStart`, `periodEnd`, `dataThrough` (the oldest among the results), `calibration` (`from`, `to`), `dutyBasis` (`published_shift`), `employees[]`, `branches[]`.

| `employees[]` | Meaning |
| --- | --- |
| `employeeId`, `name`, `role`, `employeeStatus`, `branch` | ids are this system's own |
| `resultId`, `revision` | `scope:employeeId:period`, stable; goes up when the result changes |
| `track` | `official` |
| `finalScoreBy` | always `HRM`: the parts in `quality` go into the HRM's formula |
| `score` | always `null` |
| `qcPartsStatus` | are the parts QC supplies ready: `published` all final, `provisional` some number so far, `not_rated` nothing |
| `scoreStatus` | `parts_only`, or `not_rated` when KPI is off for the person |
| `preliminaryScore` | always `null` |
| `evidenceCoverage` | 0-100, the weakest of: formula with enough evidence, checks QC reviewed, duty days known |
| `reasonCode` | see below |
| `rated` | `false` when KPI is off for the person: `score` is `null` and `reasonCode` is `NO_TASKS` |
| `weights` | percent of the final score each QC part has this month, by its name in `quality`, or `null`. With `hrmWeight` they add up to 100. A manager with too few violations to judge has `correctiveActions` 0 and the others 62.5 and 37.5: skip a part whose weight is 0 |
| `hrmWeight` | the percent the HRM adds: `40` for rated employees, `0` for managers |
| `quality.personal`, `quality.station` | the two parts QC supplies for an employee |
| `quality.branchQuality`, `quality.teamFollowUp`, `quality.correctiveActions` | the three parts QC supplies for a manager |
| `insufficientData` | the reasons behind a missing number, see `gaps` above |
| `quality.branch` | the whole branch month, for context. Not used in the person's score |
| `responsibilityPeriods` | leaders: branch result for their own dates only. `startUnknown`: the HRM has no start date, so it counts from the start of the period |
| `criticalViolations` | listed whatever the score is, with `issueId` and `taskOccurrenceId` |

`employees[].stationIds` lists the stations of their published shifts, and `stationRefs` the HRM's references for them.

**`stationRef`** is the HRM's fixed id for one station of one branch (`stn-meu-kitchen`). It is in `stationRefs`, in every violation and in every task, next to `stationId`. `null`: no station, or the HRM has not listed it. The list is kept from the last good read (`hrm_stations:v1`).

`branches[]` has `branchId`, `name`, `quality`, `criticalViolations`, `violations[]`, `leaders[]` (`employeeId`, `from`, `to`) and `periods[]` (the branch result for each leader's dates).

Each quality block has `score`, `status` (`published`, `provisional` or `not_rated`), `reasonCode`, `preliminaryScore`, `evidenceCoverage`, `required`, `done`, `reviewed`, `awaitingReview`, `late`, `missed`, `notDueYet`, `notApplicable`, `missingDutyData`, `timeliness` (`score`, `onTime`, `late`, `missed`), `evidence` (`score`, `approved`, `rejected`, `awaitingReview`) and `violations` (`fixed_in_time`, `fixed_late`, `overdue`, `within_deadline`: counts).

`branches[].violations[]` lists each violation once: `issueId`, `taskOccurrenceId`, `questionKey`, `label`, `severity`, `stationId`, `stationRef`, `shift`, `employeeId` (only where responsibility was approved), `openedAt`, `deadlineAt`, `fixedAt`, `verified`, `state`. They are already inside the QC scores, so the HRM must not deduct them again.

In `/tasks`, `stationId`, `stationRef` and `evidenceId` (the submission) come with each task, and `taskOccurrenceId` is stable: the same task on the same day always has the same id.

| `reasonCode` | Meaning |
| --- | --- |
| `OK` | final. A score of 0 here is a real zero |
| `NO_TASKS` | nothing was required |
| `AWAITING_REVIEW` | the month ended, QC has not finished |
| `INCOMPLETE` | month still running, too little evidence, or duty days missing |
| `SOURCE_UNAVAILABLE` | HRM did not answer and there is no earlier result (also HTTP 503 when v2 is off) |
| `HRM_NOT_LINKED` | the HRM is not connected yet |

When the HRM is down or its settings are lost, results already stored stay as they are and `dataThrough` stops moving.

While a month runs, its row is replaced. After it ends, every revision is kept, so a late review or a formula change can be traced. Cron recalculates this month and last month hourly.

API v1 is for display only, with the old formula. While v2 is on it answers 409 for 2027, so each month has one source.

**Scheduled is not attended.** QC reads published shifts only, never clock-ins. Somebody scheduled who did not come, with no leave recorded, keeps their tasks as missed; lateness and absence themselves are scored in the HRM's 40 only.

**Part-time staff are not rated here.** `rated` is `false`, `scoreStatus` `not_rated`, `weights` and `hrmWeight` `null`, and no part has a score. Their work counts on the branch and shows in `sharedTasksPerformed`. If the HRM rates them, that is its own rating and takes nothing from QC.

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

A station is read from `stationRef` only, looked up in the HRM's `stations[]`, and only in the branch it belongs to. A reference that is not listed, or of another branch, leaves the station unknown. Names and titles are never read. Here a station is `barista` or `kitchen`.

**Only linked ids leave.** Both feeds answer for the people and branches saved in this row and nobody else. Without the row they are empty, and `/tasks` answers 404 for a branch that is not linked. A person who is not linked shows as `null` in a task or violation.

An HRM id that equals an id here needs no link. Until a branch is linked, its results stay `INCOMPLETE`.

`shiftOccurrenceId` on a day is stored with the task owner. At most 31 days a call, so the eve of the month is read apart.

Only `apiVersion` 2 is read. Per employee: `employmentType` (`full_time`, `part_time`; `contract` and `temporary` leave the rating undecided until chosen here), `active`, `jobTitleKey`, `jobTitle` (shown only) and `stationRef`. Each day has its own `stationRef`, which the HRM takes from the roster, then the employee's file, then the title; `null` there means no station that day.

## Before switching on

1. The owner approves the formula, the minimums, and the leader weights.
2. `HRM_DUTY_API_URL` and `HRM_DUTY_API_KEY` are set, ids are linked, and leave and closures are checked on real days.
3. `prisma/migrations/0030_kpi_v2_results.sql`, `0031_kpi_v2_assignment.sql`, `0032_ops_responsibilities.sql` and `0033_station_ids.sql` are applied. They only add tables and columns.
4. `KPI_V2_ENABLED=1` is set, on staging first.

To switch off, remove `KPI_V2_ENABLED`. The KPI page and v1 go back to how they are today.

The last sync, its state and counts are in `QcAppConfig` under `hrm_sync:v1` and shown at the top of the KPI page.
