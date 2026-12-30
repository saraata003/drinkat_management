-- The station one person works at. Additive only: no existing table or row is touched.
-- Not applied to production. Needs the owner's approval. A null column: the HRM decides.

CREATE TABLE IF NOT EXISTS "KpiV2EmployeeAssignment" (
  "employeeId" TEXT NOT NULL PRIMARY KEY,
  "station" TEXT,
  "updatedById" TEXT NOT NULL,
  "updatedAt" DATETIME NOT NULL
);
