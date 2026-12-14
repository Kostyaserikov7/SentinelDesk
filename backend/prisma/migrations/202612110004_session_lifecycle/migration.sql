CREATE TABLE "FactorEnrollment" (
    "id" UUID PRIMARY KEY,
    "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "cipher" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX "FactorEnrollment_expiresAt_idx" ON "FactorEnrollment" ("expiresAt");
CREATE INDEX "FactorEnrollment_userId_idx" ON "FactorEnrollment" ("userId");
GRANT SELECT, INSERT, DELETE ON "FactorEnrollment" TO sentineldesk_app;

CREATE TABLE "SessionRevocation" (
    "sid" VARCHAR PRIMARY KEY,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX "SessionRevocation_expiresAt_idx" ON "SessionRevocation" ("expiresAt");
GRANT SELECT ON "SessionRevocation" TO sentineldesk_app;
CREATE FUNCTION desk_expire_session_revocations() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
    DELETE FROM public."SessionRevocation" WHERE "expiresAt" <= statement_timestamp();
$$;
REVOKE ALL ON FUNCTION desk_expire_session_revocations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION desk_expire_session_revocations() TO sentineldesk_app;
CREATE INDEX "session_auth_userId_idx" ON "session" (("sess" #>> '{auth,userId}'));

CREATE FUNCTION desk_remember_retired_session() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    IF OLD.sess ? 'auth' THEN
        INSERT INTO public."SessionRevocation" ("sid", "expiresAt")
        VALUES (OLD.sid, statement_timestamp() + INTERVAL '8 hours')
        ON CONFLICT ("sid") DO NOTHING;
    END IF;
    RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION desk_remember_retired_session() FROM PUBLIC;
CREATE TRIGGER session_retire AFTER DELETE ON "session"
    FOR EACH ROW EXECUTE FUNCTION desk_remember_retired_session();

CREATE FUNCTION desk_guard_session_write() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM public."SessionRevocation" WHERE sid = NEW.sid AND "expiresAt" > statement_timestamp()) THEN
        RETURN NULL;
    END IF;
    IF NEW.sess ? 'auth' AND NOT EXISTS (
        SELECT 1 FROM public."User" AS actor
        WHERE actor.id = (NEW.sess #>> '{auth,userId}')::uuid AND actor.active
        AND actor."sessionVersion"::text = NEW.sess #>> '{auth,version}'
    ) THEN
        RETURN NULL;
    END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION desk_guard_session_write() FROM PUBLIC;
CREATE TRIGGER session_guard BEFORE INSERT OR UPDATE OF sess ON "session"
    FOR EACH ROW EXECUTE FUNCTION desk_guard_session_write();

CREATE FUNCTION desk_limit_sessions() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    account text := NEW.sess #>> '{auth,userId}';
BEGIN
    IF account IS NULL THEN RETURN NEW; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(account, 13834));
    IF EXISTS (SELECT 1 FROM public."SessionRevocation" WHERE sid = NEW.sid AND "expiresAt" > statement_timestamp()) THEN
        DELETE FROM public."session" WHERE sid = NEW.sid;
        RETURN NEW;
    END IF;
    DELETE FROM public."session" AS prior
    USING (
        SELECT sid FROM public."session"
        WHERE sess #>> '{auth,userId}' = account AND expire > statement_timestamp()
        ORDER BY (sess #>> '{auth,createdAt}')::double precision DESC, (sid = NEW.sid) DESC, sid
        OFFSET 4
    ) AS overflow
    WHERE prior.sid = overflow.sid;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION desk_limit_sessions() FROM PUBLIC;
CREATE TRIGGER session_limit AFTER INSERT ON "session"
    FOR EACH ROW EXECUTE FUNCTION desk_limit_sessions();

UPDATE "session" SET "sess" = "sess" - 'factor'
WHERE "sess" ? 'factor';

DELETE FROM "session" AS prior
USING (
    SELECT sid, row_number() OVER (
        PARTITION BY sess #>> '{auth,userId}'
        ORDER BY (sess #>> '{auth,createdAt}')::double precision DESC, sid
    ) AS position
    FROM "session" WHERE sess ? 'auth' AND expire > statement_timestamp()
) AS ranked
WHERE prior.sid = ranked.sid AND ranked.position > 4;
