CREATE TABLE "RateBucket" (
    "key" TEXT PRIMARY KEY,
    "hits" INTEGER NOT NULL CHECK ("hits" > 0),
    "resetAt" TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX "RateBucket_resetAt_idx" ON "RateBucket" ("resetAt");
GRANT SELECT, INSERT, UPDATE ("hits", "resetAt"), DELETE ON "RateBucket" TO sentineldesk_app;
