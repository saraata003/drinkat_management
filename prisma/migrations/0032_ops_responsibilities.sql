-- Station responsibilities per branch and shift, and the log of moved tasks. Additive only.
-- Not applied to production. Needs the owner's approval.

CREATE TABLE IF NOT EXISTS "KpiV2Responsibility" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "branchId" TEXT NOT NULL,
  "station" TEXT NOT NULL,
  "shift" TEXT NOT NULL,
  "primaryEmployeeId" TEXT NOT NULL,
  "substituteEmployeeId" TEXT,
  "updatedById" TEXT NOT NULL,
  "updatedAt" DATETIME NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "KpiV2Responsibility_branchId_station_shift_key"
  ON "KpiV2Responsibility"("branchId", "station", "shift");

CREATE TABLE IF NOT EXISTS "KpiV2TaskTransfer" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "taskOccurrenceId" TEXT NOT NULL,
  "day" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "station" TEXT,
  "fromEmployeeId" TEXT NOT NULL,
  "toEmployeeId" TEXT,
  "reason" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL
);
CREATE INDEX IF NOT EXISTS "KpiV2TaskTransfer_branchId_day_idx" ON "KpiV2TaskTransfer"("branchId", "day");

ALTER TABLE "KpiV2TaskOwner" ADD COLUMN "shiftId" TEXT;
-- null: decided by the name of the account. Test accounts are left out of every result.
ALTER TABLE "KpiV2EmployeeAssignment" ADD COLUMN "testAccount" BOOLEAN;
