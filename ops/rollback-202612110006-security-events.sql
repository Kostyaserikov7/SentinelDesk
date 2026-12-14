-- Preserve the journal and its indexes when rolling back the application.
-- Back up the journal before removing it under the retention policy.
REVOKE INSERT ON "SecurityEvent" FROM sentineldesk_app;
