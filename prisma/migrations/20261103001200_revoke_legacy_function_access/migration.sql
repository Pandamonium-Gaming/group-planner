BEGIN;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO public.migration_history (filename)
VALUES ('standalone_revoke_legacy_function_access') ON CONFLICT DO NOTHING;

COMMIT;
