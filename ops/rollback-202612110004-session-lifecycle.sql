-- Switch to a compatible API build before removing the pending-factor store.
DROP TRIGGER session_limit ON "session";
DROP TRIGGER session_guard ON "session";
DROP TRIGGER session_retire ON "session";
DROP FUNCTION desk_limit_sessions(), desk_guard_session_write(), desk_remember_retired_session(), desk_expire_session_revocations();
DROP INDEX "session_auth_userId_idx";
DROP TABLE "FactorEnrollment", "SessionRevocation";
