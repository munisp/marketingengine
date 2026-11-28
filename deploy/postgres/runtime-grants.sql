-- Run as the migration owner after creating the application's LOGIN role and
-- applying every migration. The runtime role must not be a superuser, table
-- owner, or BYPASSRLS role; tenant isolation comes from the forced RLS policies.
GRANT USAGE ON SCHEMA public TO marketing_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO marketing_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO marketing_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO marketing_runtime;
