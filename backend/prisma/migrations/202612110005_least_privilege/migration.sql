CREATE SCHEMA desk_priv;
REVOKE ALL ON SCHEMA desk_priv FROM PUBLIC;
GRANT USAGE ON SCHEMA desk_priv TO sentineldesk_app;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE FUNCTION desk_priv.register_user(uuid, text, text, text, text, integer)
RETURNS TABLE (id uuid, name varchar, email varchar, role public."Role")
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    INSERT INTO public."User" AS account (id, name, email, "passwordHash", "totpCipher", "lastTotpStep")
    VALUES ($1, $2, $3, $4, $5, $6)
    RETURNING account.id, account.name, account.email, account.role;
$$;

CREATE FUNCTION desk_priv.advance_totp(uuid, integer, integer) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH updated AS (
        UPDATE public."User" SET "lastTotpStep" = $3 WHERE id = $1 AND active AND "sessionVersion" = $2
        AND ("lastTotpStep" IS NULL OR "lastTotpStep" < $3) RETURNING id
    ) SELECT EXISTS (SELECT 1 FROM updated);
$$;

CREATE FUNCTION desk_priv.replace_factor(uuid, integer, text, integer) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH updated AS (
        UPDATE public."User" SET "totpCipher" = $3, "lastTotpStep" = $4, "sessionVersion" = "sessionVersion" + 1
        WHERE id = $1 AND active AND "sessionVersion" = $2 RETURNING id
    ) SELECT EXISTS (SELECT 1 FROM updated);
$$;

CREATE FUNCTION desk_priv.advance_session_version(uuid, integer) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    WITH updated AS (
        UPDATE public."User" SET "sessionVersion" = "sessionVersion" + 1
        WHERE id = $1 AND active AND "sessionVersion" = $2 RETURNING id
    ) SELECT EXISTS (SELECT 1 FROM updated);
$$;

CREATE FUNCTION desk_priv.change_user(actor_id uuid, actor_version integer, target_id uuid, operation text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    target_active boolean;
    target_role public."Role";
BEGIN
    IF operation IS NULL OR operation NOT IN ('promote', 'demote', 'block', 'unblock') THEN RETURN false; END IF;
    PERFORM pg_advisory_xact_lock(3742688704);
    IF NOT EXISTS (SELECT 1 FROM public."User" WHERE id = actor_id AND role = 'ADMIN' AND active
        AND "sessionVersion" = actor_version) THEN RETURN false;
    END IF;
    SELECT active, role INTO target_active, target_role FROM public."User" WHERE id = target_id FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    IF operation IN ('promote', 'demote') AND actor_id = target_id THEN RETURN false; END IF;
    IF target_active AND target_role = 'ADMIN' AND operation IN ('block', 'demote') AND
        (SELECT count(*) FROM public."User" WHERE role = 'ADMIN' AND active) <= 1 THEN RETURN false;
    END IF;
    UPDATE public."User"
    SET active = CASE operation WHEN 'block' THEN false WHEN 'unblock' THEN true ELSE target_active END,
        role = CASE operation WHEN 'promote' THEN 'ADMIN'::public."Role"
            WHEN 'demote' THEN 'USER'::public."Role" ELSE target_role END,
        "sessionVersion" = "sessionVersion" + 1
    WHERE id = target_id;
    RETURN FOUND;
END $$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA desk_priv FROM PUBLIC;
GRANT EXECUTE ON FUNCTION desk_priv.register_user(uuid, text, text, text, text, integer),
    desk_priv.advance_totp(uuid, integer, integer), desk_priv.replace_factor(uuid, integer, text, integer),
    desk_priv.advance_session_version(uuid, integer), desk_priv.change_user(uuid, integer, uuid, text)
TO sentineldesk_app;

REVOKE INSERT, UPDATE ON "User" FROM sentineldesk_app;
REVOKE UPDATE ON "Service", "Ticket" FROM sentineldesk_app;
GRANT UPDATE ("name", "description", "active") ON "Service" TO sentineldesk_app;
GRANT UPDATE ("status", "version", "updatedAt") ON "Ticket" TO sentineldesk_app;

CREATE VIEW desk_priv.ticket_status_totals AS
    SELECT status, count(*) AS total FROM public."Ticket" GROUP BY status;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sentineldesk_analyst') THEN
        GRANT USAGE ON SCHEMA desk_priv TO sentineldesk_analyst;
        GRANT SELECT ON desk_priv.ticket_status_totals TO sentineldesk_analyst;
    END IF;
END $$;
