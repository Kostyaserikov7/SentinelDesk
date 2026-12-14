CREATE TYPE "GuestStatus" AS ENUM ('NEW', 'IN_PROGRESS', 'COMPLETED', 'REJECTED');
CREATE TABLE "GuestRequest" (
  "id" UUID PRIMARY KEY,
  "name" VARCHAR(100) NOT NULL,
  "email" VARCHAR(254) NOT NULL,
  "description" VARCHAR(2000) NOT NULL,
  "status" "GuestStatus" NOT NULL DEFAULT 'NEW',
  "version" INTEGER NOT NULL DEFAULT 0 CHECK ("version" >= 0),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "serviceId" UUID NOT NULL REFERENCES "Service"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "GuestRequest_status_createdAt_idx" ON "GuestRequest" ("status", "createdAt");
GRANT SELECT, INSERT ON "GuestRequest" TO sentineldesk_app;
GRANT UPDATE ("status", "version", "updatedAt") ON "GuestRequest" TO sentineldesk_app;
