-- Seed starting roles and their code-defined permissions idempotently.
-- Safe to apply on both a fresh database and an existing database where
-- `cli:create-admin` or custom roles already exist.
INSERT INTO "roles" ("slug", "name", "description", "is_system", "require_mfa")
VALUES
  (
    'admin',
    'Administrator',
    'System administrator with full access across all branches',
    true,
    false
  ),
  (
    'hr',
    'HR Manager',
    'Manages staff records, optional logins, branch role assignments, and branch audit logs',
    false,
    false
  ),
  (
    'branch_manager',
    'Branch Manager',
    'Read-only access to staff directory and login status within assigned branches',
    false,
    false
  ),
  (
    'staff',
    'Staff Member',
    'Standard clinic staff account with self-service access',
    false,
    false
  )
ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", p."permission"
FROM "roles" r
CROSS JOIN (
  VALUES
    ('platform.branches.read'),
    ('platform.branches.manage'),
    ('hr.staff.read'),
    ('hr.staff.write'),
    ('hr.staff.deactivate'),
    ('auth.users.read'),
    ('auth.users.write'),
    ('auth.roles.read'),
    ('auth.roles.manage'),
    ('audit.logs.read')
) AS p("permission")
WHERE r."slug" = 'admin'
ON CONFLICT ("role_id", "permission") DO NOTHING;
--> statement-breakpoint
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", p."permission"
FROM "roles" r
CROSS JOIN (
  VALUES
    ('platform.branches.read'),
    ('hr.staff.read'),
    ('hr.staff.write'),
    ('hr.staff.deactivate'),
    ('auth.users.read'),
    ('auth.users.write'),
    ('auth.roles.read'),
    ('auth.roles.manage'),
    ('audit.logs.read')
) AS p("permission")
WHERE r."slug" = 'hr'
ON CONFLICT ("role_id", "permission") DO NOTHING;
--> statement-breakpoint
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT r."id", p."permission"
FROM "roles" r
CROSS JOIN (
  VALUES
    ('platform.branches.read'),
    ('hr.staff.read'),
    ('auth.users.read'),
    ('auth.roles.read')
) AS p("permission")
WHERE r."slug" = 'branch_manager'
ON CONFLICT ("role_id", "permission") DO NOTHING;
