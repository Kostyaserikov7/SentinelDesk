BEGIN;
-- Existing invited enrollments retain their one-time digest.
ALTER TABLE "RegistrationEnrollment" ALTER COLUMN "inviteDigest" DROP NOT NULL;
CREATE INDEX "RegistrationEnrollment_email_expiresAt_idx" ON "RegistrationEnrollment" ("email", "expiresAt");

CREATE OR REPLACE FUNCTION desk_priv.register_user(uuid, text, text, text, text, integer)
RETURNS TABLE (id uuid, name varchar, email varchar, role public."Role")
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    INSERT INTO public."User" AS account (id, name, email, "passwordHash", "totpCipher", "lastTotpStep", role)
    VALUES ($1, $2, $3, $4, $5, $6, 'USER'::public."Role")
    ON CONFLICT DO NOTHING
    RETURNING account.id, account.name, account.email, account.role;
$$;

CREATE OR REPLACE FUNCTION desk_priv.change_user(actor_id uuid, actor_version integer, target_id uuid, operation text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    target_active boolean;
    target_role public."Role";
BEGIN
    IF operation IS NULL OR operation NOT IN ('demote', 'block', 'unblock') THEN RETURN false; END IF;
    PERFORM pg_advisory_xact_lock(3742688704);
    IF NOT EXISTS (SELECT 1 FROM public."User" WHERE id = actor_id AND role = 'ADMIN' AND active
        AND "sessionVersion" = actor_version) THEN RETURN false;
    END IF;
    SELECT active, role INTO target_active, target_role FROM public."User" WHERE id = target_id FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    IF operation = 'demote' AND actor_id = target_id THEN RETURN false; END IF;
    IF target_active AND target_role = 'ADMIN' AND operation IN ('block', 'demote') AND
        (SELECT count(*) FROM public."User" WHERE role = 'ADMIN' AND active) <= 1 THEN RETURN false;
    END IF;
    UPDATE public."User"
    SET active = CASE operation WHEN 'block' THEN false WHEN 'unblock' THEN true ELSE target_active END,
        role = CASE operation WHEN 'demote' THEN 'USER'::public."Role" ELSE target_role END,
        "sessionVersion" = "sessionVersion" + 1
    WHERE id = target_id;
    RETURN FOUND;
END $$;

CREATE FUNCTION desk_priv.change_password(account_id uuid, expected_version integer, session_id text, new_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    IF new_hash IS NULL OR new_hash NOT LIKE '$argon2id$%' THEN RETURN false; END IF;
    UPDATE public."User" SET "passwordHash" = new_hash, "sessionVersion" = "sessionVersion" + 1
    WHERE id = account_id AND active AND "sessionVersion" = expected_version
      AND EXISTS (
        SELECT 1 FROM public."session" WHERE sid = session_id AND expire > CURRENT_TIMESTAMP
          AND sess #>> '{auth,userId}' = account_id::text
          AND sess #>> '{auth,version}' = expected_version::text
      );
    RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION desk_priv.change_password(uuid, integer, text, text) FROM PUBLIC;
DO $$
BEGIN
    EXECUTE format('GRANT EXECUTE ON FUNCTION desk_priv.change_password(uuid, integer, text, text) TO %I',
                   current_database() || '_runtime');
END $$;
COMMIT;
