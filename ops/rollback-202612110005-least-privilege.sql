-- Quiesce API instances before restoring compatibility privileges with the previous build.
-- Restore only for the duration of a controlled rollback.
GRANT SELECT, INSERT, UPDATE ON "User", "Service", "Ticket" TO sentineldesk_app;
DROP VIEW desk_priv.ticket_status_totals;
DROP FUNCTION desk_priv.register_user(uuid, text, text, text, text, integer),
    desk_priv.advance_totp(uuid, integer, integer), desk_priv.replace_factor(uuid, integer, text, integer),
    desk_priv.advance_session_version(uuid, integer), desk_priv.change_user(uuid, integer, uuid, text);
DROP SCHEMA desk_priv;
ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO PUBLIC;
