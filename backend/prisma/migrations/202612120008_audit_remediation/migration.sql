BEGIN;
ALTER TABLE "SecurityEvent" ADD COLUMN "objectId" UUID;
CREATE INDEX "RegistrationEnrollment_inviteDigest_expiresAt_idx" ON "RegistrationEnrollment" ("inviteDigest", "expiresAt");
CREATE INDEX "Service_active_name_id_idx" ON "Service" ("active", "name", "id");
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- Historical migrations keep their checksums. Grant their effective ACL only to this database's runtime login.
DO $$
DECLARE
    app_role name := current_database() || '_runtime';
    privileges text;
BEGIN
    FOREACH privileges IN ARRAY ARRAY[
        'USAGE ON SCHEMA public, desk_priv',
        'SELECT ON "User", "SessionRevocation"',
        'SELECT, INSERT ON "Comment", "StatusEvent", "Audit", "GuestRequest", "SecurityEvent", "Service", "Ticket"',
        'SELECT, INSERT, DELETE ON "RecoveryCode", "RegistrationEnrollment", "FactorEnrollment", "RateBucket"',
        'SELECT, DELETE ON "RegistrationInvite"',
        'SELECT, INSERT, UPDATE, DELETE ON "session"',
        'UPDATE ("name", "description", "active") ON "Service"',
        'UPDATE ("status", "version", "updatedAt") ON "Ticket"',
        'UPDATE ("status", "version", "updatedAt") ON "GuestRequest"',
        'UPDATE ("hits", "resetAt") ON "RateBucket"',
        'EXECUTE ON FUNCTION desk_expire_session_revocations()',
        'EXECUTE ON FUNCTION desk_priv.register_user(uuid, text, text, text, text, integer), desk_priv.advance_totp(uuid, integer, integer), desk_priv.advance_session_version(uuid, integer), desk_priv.replace_factor(uuid, integer, text, integer), desk_priv.change_user(uuid, integer, uuid, text)'
    ] LOOP
        EXECUTE format('GRANT %s TO %I', privileges, app_role);
    END LOOP;
END
$$;
COMMIT;
