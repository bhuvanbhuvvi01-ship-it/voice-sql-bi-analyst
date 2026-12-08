-- Dedicated read-only role for analyst queries.
--
-- The API runs every analytics query inside `BEGIN READ ONLY` and switches to this role with
-- `SET LOCAL ROLE voicebi_reader`, so even a query that slipped past the SQL guard could only
-- read the retail schema: the role owns nothing and is granted SELECT on retail tables only.
-- NOLOGIN: nobody can connect as it directly; the application role is made a member instead.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'voicebi_reader') THEN
    CREATE ROLE voicebi_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'Skipping creation of voicebi_reader: current user cannot create roles';
END
$$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'voicebi_reader') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA retail TO voicebi_reader';
    EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA retail TO voicebi_reader';
    EXECUTE 'REVOKE CREATE ON SCHEMA retail FROM PUBLIC';
    -- Superusers can always SET ROLE; everyone else needs membership (with SET on PG16+).
    IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
      BEGIN
        EXECUTE format('GRANT voicebi_reader TO %I WITH SET TRUE', current_user);
      EXCEPTION WHEN syntax_error THEN
        EXECUTE format('GRANT voicebi_reader TO %I', current_user);
      END;
    END IF;
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'Could not grant voicebi_reader privileges: %', SQLERRM;
END
$$;
--> statement-breakpoint
-- PII is masked by default; ADMINs see raw values. Admins can change these in Settings.
INSERT INTO "masking_policies" ("table_name", "column_name", "strategy", "exempt_roles")
VALUES
  ('customers', 'email', 'email', '{ADMIN}'),
  ('customers', 'phone', 'partial', '{ADMIN}')
ON CONFLICT ("table_name", "column_name") DO NOTHING;
