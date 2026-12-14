BEGIN;
ALTER TABLE "Service" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0 CHECK ("version" >= 0);
DO $$
BEGIN
    EXECUTE format('GRANT UPDATE ("version") ON "Service" TO %I', current_database() || '_runtime');
END $$;
COMMIT;
