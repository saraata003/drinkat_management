-- KPI v2 results with revisions. Additive only: no existing table or row is touched.
-- Not applied to production. Needs the owner's approval, before KPI_V2_ENABLED is set.

CREATE TABLE IF NOT EXISTS "KpiV2Result" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "resultId" TEXT NOT NULL,
  "scope" TEXT NOT NULL,
  "subjectId" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "formulaVersion" TEXT NOT NULL,
  "periodEnded" BOOLEAN NOT NULL,
  "revision" INTEGER NOT NULL,
  "contentHash" TEXT NOT NULL,
  "resultJson" TEXT NOT NULL,
  "generatedAt" DATETIME NOT NULL,
  "dataThrough" DATETIME NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "KpiV2Result_resultId_revision_key" ON "KpiV2Result"("resultId", "revision");
CREATE INDEX IF NOT EXISTS "KpiV2Result_period_scope_idx" ON "KpiV2Result"("period", "scope");

-- Who a per-shift task belongs to, stored before its window opens.
CREATE TABLE IF NOT EXISTS "KpiV2TaskOwner" (
  "taskOccurrenceId" TEXT NOT NULL PRIMARY KEY,
  "day" TEXT NOT NULL,
  "employeeId" TEXT NOT NULL,
  "assignedAt" DATETIME NOT NULL
);
CREATE INDEX IF NOT EXISTS "KpiV2TaskOwner_day_idx" ON "KpiV2TaskOwner"("day");

-- KPI on or off for one person. No row: the HRM decides.
CREATE TABLE IF NOT EXISTS "KpiV2EmployeeSetting" (
  "employeeId" TEXT NOT NULL PRIMARY KEY,
  "enabled" BOOLEAN NOT NULL,
  "updatedById" TEXT NOT NULL,
  "updatedAt" DATETIME NOT NULL
);
