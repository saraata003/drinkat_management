-- Fixed station ids for inspection questions and for the violations they raise. Additive only.
-- Not applied to production. Needs the owner's approval.

CREATE TABLE IF NOT EXISTS "KpiV2QuestionStation" (
  "templateId" TEXT NOT NULL,
  "questionKey" TEXT NOT NULL,
  "stationId" TEXT NOT NULL,
  "updatedById" TEXT NOT NULL,
  "updatedAt" DATETIME NOT NULL,
  PRIMARY KEY ("templateId", "questionKey")
);

CREATE TABLE IF NOT EXISTS "KpiV2IssueStation" (
  "issueId" TEXT NOT NULL PRIMARY KEY,
  "stationId" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL
);
