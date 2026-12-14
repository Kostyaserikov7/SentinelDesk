-- Close public signup before detaching the v2 application.
-- This discards unused invites and incomplete enrollments.
DROP TABLE "RegistrationEnrollment", "RegistrationInvite";
