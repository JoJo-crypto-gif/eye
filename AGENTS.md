# Eye Clinic ERP: project rules

## Product
An ERP for an eye clinic. Build HR and authentication first. Inventory and other modules come later.
Do not build later modules until asked.

## Stack
- Backend: Node.js LTS, TypeScript (strict), Fastify, Drizzle ORM, PostgreSQL 18
- Frontend: React, TypeScript, Vite
- One repo with workspaces: `server`, `web`, `shared`
- Local dev: Postgres in Docker Compose; server and web run directly
- Use current stable releases, check official docs for APIs, and commit the lockfile

## Architecture
- A modular monolith: one deployable Fastify app
- Layout: `server/src/platform` (config, db, auth, audit, http),
  `server/src/modules/<name>`, `server/drizzle` (migrations), `web/src/features/<name>`
- Each module is a Fastify plugin that owns its schema, routes, services and permissions
- Modules call each other only through service interfaces, never another module's tables
- Adding a module must not require rewriting auth, permissions or audit
- REST under `/api/v1`, one consistent error format, paginated lists
- Validate every request at runtime with schemas; share types through `shared`

## Multiple branches and load
- One central system serves every branch
- Keep the app stateless (sessions and rate limits in Postgres) so more copies can run
- Use a database connection pool with limits, and request timeouts
- Index `branch_id` and other filtered columns; avoid N+1 queries
- Load-test key endpoints before release

## Database
- Every schema change is a reviewed, committed migration from `drizzle-kit generate`,
  applied with `drizzle-kit migrate`. Never use `drizzle-kit push` outside throwaway local work
- Never edit a migration that has been applied. Add a new one
- PostgreSQL 18 is required for `uuidv7()`
- UUID (`uuidv7()`) keys, `created_at` and `updated_at`, soft deactivation for staff
- Tables carry `branch_id` where data belongs to a branch

## HR and access rules
- `staff` and `users` are separate. A user links to at most one staff record
- HR chooses whether a new staff member gets a login (default: no)
- Login is by emailed one-time set-password link. No public sign-up
- Permissions are strings such as `hr.staff.read`; roles group them
- Users can hold multiple roles, each scoped to one branch or all branches (`user_roles.branch_id` null = all). Staff have a separate home branch. No "deny" rules; job title is not a role
- Only an Admin can grant or revoke Admin, all-branches roles, or any role containing `auth.roles.manage`, or disable an Admin (never the last active Admin). Nobody can change their own role, approve their own leave/appraisal, or assign/revoke permissions they do not hold in that branch
- HR records leave for staff without logins
- The first Admin is created by a command-line setup step
- Deactivating staff disables the login and ends all sessions

## Security (non-negotiable)
- Deny by default. The server checks permission and branch scope on every request
- Passwords: Argon2id. Server-side sessions with hashed tokens in
  `HttpOnly`, `Secure`, `SameSite` cookies. No tokens in localStorage
- Sessions: 12h max lifetime, 30 min idle timeout, 5 min re-authentication window
- MFA is optional per user: TOTP (`otplib`) and passkeys (`@simplewebauthn`),
  with one-time recovery codes. Include a per-role "require MFA" setting, off by default
- Passkeys support both MFA and passwordless login, with user verification required
- Encrypt TOTP secrets; hash recovery codes and reset tokens
- Ask for re-authentication before changing password, email or MFA
- `EmailService` is pluggable; dev capture is forbidden in production; SMTP is required before real users
- Rate-limit login, MFA and reset. Protect against CSRF. Set security headers
- Audit logins, failures, MFA changes, role changes and staff edits. Append-only
- Never log or commit passwords, tokens or secrets. Keep `.env` out of Git
- Use only fake data in development
- Run `npm audit` and keep dependencies few

## Frontend
- Feature folders, one shared API client, accessible forms
- Hiding a button is not security
- Read both `web/DESIGN.md` (colours, typography, spacing, and components) and `docs/ui-guidelines.md` (forms, states, accessibility, motion, and responsive patterns) before any UI work
- Use the Transitions.dev skill for motion. Keep it subtle and respect
  `prefers-reduced-motion`

## How to work
- Plan first and wait for approval before writing code
- One small step at a time, with tests, including "wrong role is refused" tests
- Run the build and tests before saying a step is done, and report failures honestly
- Explain each change in plain terms so the owner can review it
- Ask before adding a dependency or changing the architecture
