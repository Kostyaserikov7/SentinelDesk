CREATE TABLE "SecurityEvent" (
    "id" UUID PRIMARY KEY,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requestId" UUID NOT NULL,
    "kind" VARCHAR(64) NOT NULL,
    "result" VARCHAR(16) NOT NULL CHECK ("result" IN ('SUCCESS', 'FAILURE', 'ALERT')),
    "code" VARCHAR(64),
    "subject" CHAR(64),
    "source" CHAR(64) NOT NULL,
    "client" CHAR(64)
);
CREATE INDEX "SecurityEvent_createdAt_idx" ON "SecurityEvent" ("createdAt");
CREATE INDEX "SecurityEvent_requestId_idx" ON "SecurityEvent" ("requestId");
CREATE INDEX "SecurityEvent_kind_createdAt_idx" ON "SecurityEvent" ("kind", "createdAt");
GRANT SELECT, INSERT ON "SecurityEvent" TO sentineldesk_app;
