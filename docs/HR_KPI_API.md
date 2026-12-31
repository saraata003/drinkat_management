# HR KPI API

Read-only feed that lets an external HR system read employee KPI scores. For display only: ratings from 1/1/2027 come from [v2](KPI_V2.md), and while v2 is on this answers 409 for 2027.

```
GET /api/integrations/hr/kpi?period=2026-12
X-API-Key: <HR_KPI_API_KEY>
```

`Authorization: Bearer <key>` also works. A key in the URL is refused. Call it from the HR server, never from a browser.

## Parameters

| Name | Required | Value |
| --- | --- | --- |
| `period` | yes | `YYYY-MM` (month), `YYYY-Www` (ISO week) or `YYYY-MM-DD` (day), Asia/Amman |
| `employeeId` | no | one employee |
| `branchId` | no | one branch |

## Response

```json
{
  "apiVersion": 1,
  "generatedAt": "2026-12-28T19:40:01.705Z",
  "period": "2026-12",
  "range": "month",
  "timeZone": "Asia/Amman",
  "purpose": "operational_hr_review_only",
  "use": "display_and_comparison_only",
  "employmentDecisionUse": false,
  "count": 1,
  "employees": [
    {
      "employeeId": "cmy7ollag000910xg0fk7wts8",
      "name": "Example",
      "role": "staff",
      "employeeStatus": "active",
      "branch": { "id": "cmy7olla1000010xgu9hys8rp", "name": "MEU" },
      "score": 86.5,
      "scoreStatus": "published",
      "components": [
        { "key": "timeliness", "weight": 15, "score": 90, "status": "scored", "evidenceCount": 12 }
      ],
      "hrReview": { "status": "completed", "reviewedAt": "2026-12-28T10:00:00.000Z" }
    }
  ]
}
```

- `score` is 0-100 or `null`. Never store `null` as zero.
- `scoreStatus`: `published` (has a score), `provisional` (assistant manager, branch-level only, no individual score), `not_rated` (not enough evidence), `not_calculated` (nothing stored for that period).
- `role`: `staff`, `assistant_manager` or `manager`. Other roles have no KPI and are not returned.
- `employeeStatus`: `active`, `on_leave` or `terminated`. People who left appear only in periods they were scored in.
- `hrReview` is `null`, or `pending`, `flagged` or `completed` with its time. Review comments are not returned.
- Salary, phone, documents and HR note reasons are never returned.

## Matching employees

This system does not store the HR employee number. Keep a mapping on the HR side, `employeeId` to HR employee number, confirmed once per person. Do not match on names automatically: names can repeat or be spelled differently.

## Timing

Scores are stored by the existing cron, which walks the roster in batches and refreshes the current day, week and month. This endpoint only reads what is stored. Once a period ends the cron stops refreshing it, so evidence reviewed later may not be reflected. Once a day is enough for the HR side to read.

## Errors

| Status | Meaning |
| --- | --- |
| 400 | `period` missing or invalid |
| 401 | key missing or wrong |
| 429 | rate limited; wait `Retry-After` seconds |
| 501 | `HR_KPI_API_KEY` not set, or shorter than 32 characters |
| 503 | database busy; retry |

## Setup

1. Generate a key: `openssl rand -hex 32`. Use a new one, not `CRON_SECRET` or `NEXTAUTH_SECRET`.
2. Save it on the Worker: `npx wrangler secret put HR_KPI_API_KEY`. Never commit it.
3. Deploy, then save the same key in the HR server's secret storage.

To rotate, repeat steps 2 and 3. To switch the link off, delete the secret.

`employmentDecisionUse: false` carries over the existing KPI policy: scores are for HR review and must not automatically drive salary, discipline or termination.
