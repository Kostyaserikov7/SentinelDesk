CREATE TABLE "RegistrationInvite" (
    "digest" TEXT PRIMARY KEY,
    "email" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX "RegistrationInvite_expiresAt_idx" ON "RegistrationInvite" ("expiresAt");

CREATE TABLE "RegistrationEnrollment" (
    "id" UUID PRIMARY KEY,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "cipher" TEXT NOT NULL,
    "inviteDigest" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX "RegistrationEnrollment_expiresAt_idx" ON "RegistrationEnrollment" ("expiresAt");

GRANT SELECT, DELETE ON "RegistrationInvite" TO sentineldesk_app;
GRANT SELECT, INSERT, DELETE ON "RegistrationEnrollment" TO sentineldesk_app;

UPDATE "session" SET "sess" = "sess" - 'enrollment' - 'challenge'
WHERE "sess" ? 'enrollment' OR "sess" ? 'challenge';
