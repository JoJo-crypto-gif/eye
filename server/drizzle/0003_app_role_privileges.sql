DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'eye_clinic_app') THEN
    CREATE ROLE eye_clinic_app NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END
$$;
--> statement-breakpoint
REVOKE ALL ON SCHEMA public FROM eye_clinic_app;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO eye_clinic_app;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM eye_clinic_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "audit_logs" FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  "branches",
  "roles",
  "role_permissions",
  "users",
  "user_roles",
  "sessions",
  "staff"
TO eye_clinic_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "audit_logs" TO eye_clinic_app;
