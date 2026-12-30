# Phase 3 Plan: HR & Access Management

**Status:** Completed (Steps 1–8 implemented and verified)
**Context Roadmap:**
1. Foundation *(done)*
2. Authentication, MFA, account security *(done)*
3. **HR and access management *(done)***
4. Leave, licences with expiry reminders, documents
5. Pre-release readiness, then a pilot at one branch
6. Shifts, attendance, fuller dashboard (completes HR v1)
- Later: appraisals, announcements, surveys, payroll, inventory

---

## 1. Core Security & Policy Rules (Each Tested Including Refusals)

### Branches & Staff
- Only a **global Admin** creates or edits branches.
- Refuse deactivating a branch (`is_active = false`) if it still has active staff (`409`).
- Refuse creating staff, transferring staff, reactivating staff, or assigning roles at an inactive branch (`409`).
- The server derives branch scope from the database record, never solely from the browser. HR at one branch cannot read or change another branch's staff.
- Moving staff between branches requires `hr.staff.write` at **both** the source branch and the destination branch.

### Roles & Assignments
- Only a **global Admin** creates, edits, or deletes roles (check `isGlobalAdmin(principal)`, not just `auth.roles.manage`, which HR may hold to assign roles).
- Permissions are picked strictly from the list defined in code (`shared/src/permissions.ts`), never typed in.
- On the **`admin`** role, a global Admin may change **only `require_mfa`**. `name`, `slug`, `description`, and `permissions` stay locked (`403`), and `admin` can never be deleted (`403`).
- A role assigned to anyone cannot be deleted (`409`).
- **Admin-only delegation of `auth.roles.manage`:** Only a global Admin may assign or revoke any role that contains `auth.roles.manage` (so HR Managers cannot appoint, remove, or deactivate other HR Managers). Enforced in `server/src/platform/auth/policy.ts` and documented in `AGENTS.md`.
- **Non-Admin role assignment & listing scope:**
  - A non-Admin may assign roles **only** to staff whose home branch (`staff.branch_id`) is a branch where the caller holds `auth.roles.manage` (and where the caller holds `auth.roles.manage` + every permission of the target role in the target branch).
  - Listing a user's roles (`GET /api/v1/users/:userId/roles`) shows a non-Admin **only** assignments in branches where the caller holds `auth.users.read` (never leaking global or other-branch roles).
- **Concurrency-safe Admin protection:** Role revocation and user deactivation/disable both lock the **same `admin` role row** (`SELECT id FROM roles WHERE slug = 'admin' FOR UPDATE`) so neither (nor a race between them) can leave zero active global Admins (`409`).
- **`require_mfa` enforcement (dual defense):**
  1. When a `require_mfa = true` role is **assigned** to a user, OR when `require_mfa` is switched from `false → true` on a role, delete all sessions with `mfa_verified_at IS NULL` for the affected user(s).
  2. In `registerSessionResolver`, reject (`401`) any `'verified'` session whose `mfa_verified_at IS NULL` if the user holds any role with `require_mfa = true`.

### `sessions.mfa_verified_at` Contract
`createSession()` requires `mfaVerifiedAt: Date | null` explicitly (no default, fail-closed). `mfa_verified_at` is set **only** when a second factor or a user-verified passkey was actually checked:

| Session-creation / update path | Second factor or UV passkey checked? | `mfa_verified_at` |
| :--- | :---: | :--- |
| `POST /api/v1/auth/login` (`verified`, `pending_challenge`, or `pending_setup`) | No | `NULL` |
| `POST /api/v1/auth/mfa/verify` (TOTP or recovery code) | Yes | `currentTime` |
| `POST /api/v1/auth/mfa/passkey/verify` (UV passkey challenge) | Yes | `currentTime` |
| `POST /api/v1/auth/mfa/totp/confirm` (`pending_setup` rotation; or verified first enrolment in-place) | Yes (live TOTP checked) | `currentTime` |
| `POST /api/v1/auth/passkeys/register/verify` (`pending_setup` rotation; or verified first enrolment in-place, UV=true) | Yes (UV passkey checked) | `currentTime` |
| `POST /api/v1/auth/passkeys/login/verify` (passwordless UV passkey login) | Yes (UV passkey checked) | `currentTime` |
| `POST /api/v1/auth/password/change` (session rotation) | No (rotation only) | **Copied verbatim from old session** (`NULL` stays `NULL`; timestamp stays unchanged — never creates one) |
| `POST /api/v1/auth/reauthenticate` (password-only vs. with TOTP/recovery) | Only when 2nd factor checked | Unchanged if password-only; `currentTime` if 2nd factor checked |
| `POST /api/v1/auth/reauthenticate/passkey/verify` (UV passkey) | Yes | `currentTime` |

### Optional Logins & Emailed Invites
- Permission required to create a login or resend an invite: **`auth.users.write`** (combined with `hr.staff.write` at the staff member's home branch).
- Optional when creating staff (`createLogin` defaults to `false`).
- Uses single-use `set_password` tokens valid for **72 hours**. Resending voids any prior unused link.
- **Never** attach a staff record to an existing user just because the email matches (`409` on duplicate user email).
- **Invited-user email edit rule:**
  - If an invited user has **not** set a password (`users.password_hash IS NULL`), changing their staff email requires `auth.users.write` (plus `hr.staff.write`), updates `users.email` (refusing `409` if already used by another user), and voids the old `set_password` link.
  - Once a password **is** set (`users.password_hash IS NOT NULL`), editing `staff.email` **never** changes `users.email`.

### Staff Deactivation & Admin-Only Reactivation
- Deactivation requires `hr.staff.deactivate` at the staff member's home branch.
- No self-deactivation (`403`).
- If the target holds **any** role the caller could not revoke (including `admin`, any role with `auth.roles.manage`, an all-branches role, another branch's role, or higher permissions), only a global Admin may deactivate (`403`).
- In **one transaction**: deactivate `staff`, disable linked `users` (locking `admin` role row so last active Admin cannot be disabled), delete all `sessions`, void all unused `auth_tokens` (`set_password`, `password_reset`, `email_change`), delete pending `webauthn_challenges`, and audit.
- **Admin-only reactivation (`POST /api/v1/staff/:staffId/reactivate`):**
  - Strictly global Admin only (`requireGlobalAdmin`).
  - Refuses if staff is already active (`409`) or if their home branch is inactive (`409`).
  - In **one transaction**: marks `staff` active (`deactivated_at = NULL`), **deletes all old `user_roles` assignments** for the linked user so roles must be intentionally granted again, re-enables the linked `users` row (`is_active = true, disabled_at = NULL`) if present, and records an audit entry with removed role count.

### Audit & Privileges
- Every change is audited. Role changes record permissions before and after.
- Reading the audit log requires `audit.logs.read` and is filtered by branch; entries with `branch_id IS NULL` are strictly global Admin only.
- `ipAddress` and `userAgent` are returned to global Admins only (`null` for all non-Admins).
- If a non-Admin sees a staff branch transfer only because they hold `audit.logs.read` on the source branch (and not the destination branch), return only `staffName`, `fromBranchId`, and `toBranchId` in `metadata` with no `before`/`after` snapshot.
- Any new tables receive explicit `eye_clinic_app` grants in their migration.

---

## 2. Approved Starting Roles & Permissions

### Code-Defined Permission Catalogue (`shared/src/permissions.ts`)
- `platform.branches.read`
- `platform.branches.manage`
- `hr.staff.read`
- `hr.staff.write`
- `hr.staff.deactivate`
- `auth.users.read`
- `auth.users.write` *(required to create a login, resend invite, or change an unactivated invited user's login email)*
- `auth.roles.read`
- `auth.roles.manage` *(roles containing this permission may only be assigned/revoked by a global Admin)*
- `audit.logs.read`

### Seeded Starting Roles (Migration `0006`)

| Role (`slug`) | `is_system` | Default `require_mfa` | Permissions | Assignable by HR at HR's branch? |
| :--- | :---: | :---: | :--- | :---: |
| **Administrator** (`admin`) | `true` | `false` | All 10 permissions | No (global Admin only) |
| **HR Manager** (`hr`) | `false` | `false` | `platform.branches.read`, `hr.staff.read`, `hr.staff.write`, `hr.staff.deactivate`, `auth.users.read`, `auth.users.write`, `auth.roles.read`, `auth.roles.manage`, `audit.logs.read` *(9)* | No (contains `auth.roles.manage` → global Admin only) |
| **Branch Manager** (`branch_manager`) | `false` | `false` | `platform.branches.read`, `hr.staff.read`, `auth.users.read`, `auth.roles.read` *(4 — read-only on staff, no `audit.logs.read`)* | Yes (subset of HR; no `auth.roles.manage`) |
| **Staff Member** (`staff`) | `false` | `false` | *(none — 0)* | Yes (subset of HR; no `auth.roles.manage`) |

---

## 3. Migrations Across Phase 3

All core tables already exist with UUIDv7 keys, indexes, and `eye_clinic_app` grants. Four reviewed migrations are added (never editing `0000`–`0005`):

1. **`0006_seed_starting_roles.sql`** *(Step 1 — custom Drizzle migration)*: Idempotently seeds `admin`, `hr`, `branch_manager`, `staff` and their `role_permissions` with `ON CONFLICT DO NOTHING` (safe on both fresh and pre-bootstrapped databases).
2. **`0007`** *(Step 2 — `drizzle-kit generate`)*: Adds nullable `address text` and `phone text` columns to `branches`.
3. **`0008`** *(Step 5 — `drizzle-kit generate`)*: Adds nullable `mfa_verified_at timestamptz` column and `(user_id, mfa_verified_at)` index to `sessions`.
4. **`0009_audit_logs_transfer_branch_idx.sql`** *(Step 7 — `drizzle-kit generate`)*: Adds partial btree expression indexes `audit_logs_from_branch_idx` on `((metadata ->> 'fromBranchId')) WHERE ((metadata ->> 'fromBranchId') IS NOT NULL)` and `audit_logs_to_branch_idx` on `((metadata ->> 'toBranchId')) WHERE ((metadata ->> 'toBranchId') IS NOT NULL)`.

---

## 4. Phase 3 Build Steps (Ordered)

### Step 1: Seeded Roles/Permissions, `AGENTS.md` + Policy Update, & ERP App Layout
- **Migration:** `0006_seed_starting_roles.sql`.
- **Policy & Docs:** Update `AGENTS.md` and `server/src/platform/auth/policy.ts` (global-Admin-only assign/revoke for roles containing `auth.roles.manage`); add `PERMISSION_CATALOG`, `ALL_PERMISSIONS`, `knownPermissionSchema`, `STARTING_ROLE_SLUGS` to `shared/src/permissions.ts`; reuse `ALL_PERMISSIONS` in `cli:create-admin`.
- **API:** `GET /api/v1/permissions` (`auth.roles.read` in any branch).
- **Frontend:** ERP `AppShell` with persistent desktop sidebar, accessible mobile navigation drawer (Transitions.dev + Modern Web Guidance), **Dashboard** (`/`, placeholder), and **Account** (`/account`, moving existing Account Security inside the shell).
- **Tests:** Fresh + existing-DB `0006` idempotency; `policy.ts` unit tests for `auth.roles.manage` restriction; `GET /api/v1/permissions` allowed & refused (`401`/`403`); `AppShell` layout render tests.

### Step 2: Branches
- **Migration:** `0007` (`branches.address`, `branches.phone`).
- **API (`server/src/platform/branches/`):**
  - `GET /api/v1/branches` (paginated, filtered to authorized branches)
  - `GET /api/v1/branches/:branchId` (`platform.branches.read` on `:branchId`)
  - `POST /api/v1/branches` (global Admin only; `{ code, name, address?, phone? }`; audited)
  - `PATCH /api/v1/branches/:branchId` (global Admin only; refuses `isActive: false` when active staff exist in that branch → `409`; audited before/after)
- **Frontend:** `web/src/features/branches/` list, filters, pagination, and Admin create/edit modal.
- **Tests:** Admin CRUD & duplicate code `409`; non-Admin (HR, Branch Manager, custom role with `platform.branches.manage`) refused `403`; branch-scoped visibility; refusing branch deactivation with active staff (`409`) and allowing it once all branch staff are inactive.

### Step 3: Staff Records
- **API (`server/src/modules/hr/`):**
  - `GET /api/v1/staff` (paginated, branch-filtered, search, active filter; `403` on unauthorized `branchId` filter; batched login status via `PlatformUserService`)
  - `GET /api/v1/staff/:staffId` (`hr.staff.read` against DB `staff.branchId`)
  - `POST /api/v1/staff` (`hr.staff.write` against `body.branchId`; must call `branchService.assertBranchActive(body.branchId, tx, { forShare: true })` inside the same transaction as the staff insert so it cannot race with branch deactivation (`FOR UPDATE` in `updateBranch`); refuses inactive branch `409`; `userId = null`; audited)
  - `PATCH /api/v1/staff/:staffId` (`FOR UPDATE`; `hr.staff.write` against DB `existing.branchId`; moving branches requires `hr.staff.write` at **both** branches and must call `branchService.assertBranchActive(nextBranchId, tx, { forShare: true })` inside the same transaction as the staff update so it cannot race with branch deactivation; refuses editing deactivated staff `409`; audited)
- **Frontend:** `web/src/features/hr/` staff directory, filters, detail view, create/edit forms.
- **Tests:** Cross-branch refusals (`403`); transfer requires write at both branches; inactive branch refused (`409`); creating/moving staff acquires `FOR SHARE` via `assertBranchActive` inside the same transaction so concurrent branch deactivation cannot race; Branch Manager read-only; audit entries verified.

### Step 4: Optional Login with Emailed Invite (Off by Default)
- **API:**
  - Extend `POST /api/v1/staff` with `createLogin` (default `false`; requires `auth.users.write` + `hr.staff.write` at `body.branchId` + email; creates new `users` row with `password_hash = NULL`, links `staff.user_id`, issues 72h single-use `set_password` token, emails `/set-password?token=...`; never attaches to an existing user with matching email → `409`).
  - `POST /api/v1/staff/:staffId/login` (adds login + 72h invite to an existing active staff member with `userId === null`; `hr.staff.write` + `auth.users.write` at `staff.branchId`; refuses inactive branch/staff or duplicate email `409`).
  - `POST /api/v1/staff/:staffId/login/resend-invite` (voids old `set_password` token, emails fresh 72h link; `409` if password already set or user disabled; rate-limited).
  - Extend `PATCH /api/v1/staff/:staffId` email change behavior: if linked user has `password_hash IS NULL`, changing `staff.email` requires `auth.users.write`, updates `users.email` (refusing `409` on collision), voids pending `set_password` tokens, and audits; if `password_hash IS NOT NULL`, `users.email` is never changed.
- **Frontend:** Unchecked-by-default `"Create login and send invite email"` toggle on Staff create + `"Create login & send invite"` / `"Resend invite"` actions on Staff detail.
- **Tests:** Default `false`; missing `auth.users.write` refused (`403`); 72h expiry; resend voids old link; duplicate user email returns `409` without linking; pre-password staff email edit updates `users.email` + voids invite + requires `auth.users.write`; post-password staff email edit never changes `users.email`.

### Step 5: Role Management, `require_mfa` Enforcement & Role Assignment/Revocation
- **Migration:** `0008` (`sessions.mfa_verified_at` + index); update all `createSession` call sites, in-place MFA/reauth handlers, and `registerSessionResolver` (rejects `'verified'` session with `mfa_verified_at IS NULL` when user holds any `require_mfa = true` role).
- **API (`server/src/platform/auth/role-service.ts` & `role-routes.ts`):**
  - `GET /api/v1/roles`, `GET /api/v1/roles/:roleId` (`auth.roles.read`)
  - `POST /api/v1/roles` (global Admin only; code-defined permissions only; audited with before/after permissions)
  - `PATCH /api/v1/roles/:roleId` (global Admin only; on `admin` role allows changing `requireMfa` **only** and refuses other edits `403`; switching `require_mfa` `false → true` deletes affected `mfa_verified_at IS NULL` sessions; audited with before/after permissions & `terminatedSessions`)
  - `DELETE /api/v1/roles/:roleId` (global Admin only; refuses `admin` `403` and assigned roles `409`; audited)
  - `GET /api/v1/users/:userId/roles` (Admin sees all; non-Admin sees **only** assignments for branches where caller holds `auth.users.read`)
  - `POST /api/v1/users/:userId/roles` (`RoleAssignmentService` using `assertCanAssignRole`; refuses inactive branch `409`; non-Admin may assign only to active staff whose home branch is one where caller holds `auth.roles.manage`; locks target `users` row `FOR UPDATE`; fail-closed `expectedLoginEmail` check when target user has `password_hash IS NULL` — refuses `409` if missing or no longer matching `users.email`; assigning a `require_mfa = true` role deletes target user's `mfa_verified_at IS NULL` sessions; audited with before/after permissions)
  - `DELETE /api/v1/users/:userId/roles/:assignmentId` (`RoleAssignmentService` using `assertCanRevokeRole`; locks `admin` role row `FOR UPDATE` so last active global Admin cannot be revoked `409`; audited with before/after permissions)
- **Frontend:** `web/src/features/roles/` Roles screen (checkbox permission picker, Transitions.dev `require_mfa` toggle, `admin` locked except `require_mfa`) + Role Assignment panel on Staff detail.
- **Tests:** Every session-creation path's `mfa_verified_at` (including `password/change` copying verbatim and never fabricating a timestamp); session resolver rejecting `'verified'` + `mfa_verified_at IS NULL` when user holds a `require_mfa` role; both `require_mfa` triggers (assigning role + toggling switch); Admin role `require_mfa`-only edit vs locked fields/delete; HR cannot CRUD roles (`403`), cannot assign/revoke `hr` (`auth.roles.manage`), cannot assign to staff whose home branch is outside caller's `auth.roles.manage` scope, cannot assign at inactive branch (`409`); non-Admin role list filters to caller's branches only; concurrent revoke + disable last-Admin lock test; before/after audit metadata.

### Step 6: Staff Deactivation & Admin-Only Reactivation
- **API (`server/src/modules/hr/` + `PlatformUserService`):**
  - `POST /api/v1/staff/:staffId/deactivate`: checks `hr.staff.deactivate` at DB `staff.branchId`; blocks self-deactivation (`403`); non-Admin blocked (`403`) if target holds any role caller cannot revoke (including `hr`/any role with `auth.roles.manage`, `admin`, all-branches, other branch, or higher permissions); single transaction deactivates `staff`, disables `users` (locking `admin` role row; last active Admin → `409`), deletes `sessions`, voids unused `auth_tokens`, deletes `webauthn_challenges`, and audits.
  - `POST /api/v1/staff/:staffId/reactivate`: **global Admin only** (`requireGlobalAdmin`); refuses if already active (`409`) or home branch is inactive (`409`); single transaction marks `staff` active, **removes all old `user_roles` assignments** for linked user so roles must be re-granted intentionally, re-enables linked `users` row if present, and audits `hr.staff.reactivated`.
- **Frontend:** Staff detail `"Deactivate staff"` (confirmation dialog + reason) and Admin-only `"Reactivate staff"` (confirmation dialog warning that old roles are cleared).
- **Tests:** Deactivation without/with login (atomic disable + sessions + tokens voided); self-deactivation `403`; HR refused (`403`) deactivating another HR Manager, cross-branch role holder, all-branches role holder, or Admin; last active Admin `409`; Admin-only reactivation clears all old `user_roles`, refuses non-Admin (`403`) and inactive branch (`409`), and writes audit entry.

### Step 7: Read-Only, Paginated Audit Log
- **Migration:** `0009_audit_logs_transfer_branch_idx.sql` — partial btree expression indexes using `(metadata ->> 'fromBranchId') IS NOT NULL` and `(metadata ->> 'toBranchId') IS NOT NULL` (never `metadata ? 'key'`).
- **API (`server/src/platform/audit/query-service.ts` & `routes.ts`):**
  - `GET /api/v1/audit-logs` (`audit.logs.read`, paginated max 100, `Cache-Control: no-store`, filters: `branchId`, `globalOnly`, `action`, `outcome`, `targetType`, `actorUserId`, `from`, `to`).
  - `globalOnly` is parsed strictly as `"true"` / `"false"` (invalid strings return `400`; `"false"` never coerces to `true`; `globalOnly=true` cannot combine with `branchId`).
  - A `to` calendar date (`YYYY-MM-DD`) includes that entire day (`created_at < nextDay 00:00:00.000Z`).
  - Non-Admin gets `403` for unauthorized `branchId` or `globalOnly=true`, and default results strictly exclude `branch_id IS NULL` (even for non-Admin with all-branches `audit.logs.read`). Single joined query plus at most one batched branch lookup for transfer references (no N+1).
  - **Branch transfer visibility & source-branch redaction:** A staff branch transfer appears in **both** the source branch's and the destination branch's audit logs (matching `audit_logs.branch_id` as well as `(metadata ->> 'fromBranchId')` and `(metadata ->> 'toBranchId')`, while staying hidden from unrelated third branches). If a non-Admin sees a transfer **only** because they hold `audit.logs.read` on the source branch (and not the destination branch), `metadata` is redacted to `{ staffName, fromBranchId, toBranchId }` with no `before`/`after` snapshot (no `phone`, `email`, or destination edits).
  - **Admin-only client metadata:** `ipAddress` and `userAgent` are returned to global Admins only (`null` for all non-Admins).
- **Frontend:** `web/src/features/audit/` read-only table, filters, native `<dialog>` metadata viewer (showing IP/User-Agent only when present), pagination, and sidebar/dashboard navigation gated by `audit.logs.read`.
- **Tests:** Wrong roles (`branch_manager`, `staff`, custom role without `audit.logs.read`) refused `403`; anonymous `401`; branch isolation; branch transfers visible in both source and destination branch audit logs (hidden from third branch) with source-branch-only snapshot redaction proving `phone` and `email` are absent; `ipAddress`/`userAgent` Admin-only; strict `globalOnly` parsing (`"false"` stays `false`, invalid values `400`); whole-day `to` date inclusive check; PostgreSQL `EXPLAIN` check with `enable_seqscan = off` proving the transfer query uses `audit_logs_from_branch_idx` and `audit_logs_to_branch_idx`; pagination, filter, and read-only tests.

### Step 8: Phase 3 Verification Pass
- **Security & architecture hardening:**
  - Central `onSend` hook in `server/src/app.ts` setting `Cache-Control: no-store` and `Pragma: no-cache` on all `/api/v1/*` routes other than `/api/v1/health`.
  - In-transaction live-actor re-verification (`users.is_active = true` + live role/permission check under `roles(admin) FOR SHARE`) in `createRole`, `updateRole`, `deleteRole`, and `assignUserRole` (matching `revokeUserRole` and `resetStaffLogin`).
  - Modal dialog heading (`<h2>`) and single-text pagination consistency across all Phase 3 directory pages and dialogs.
- **Verification suite (`server/test/phase3-verification-step8.test.ts`):**
  - Central `no-store` verification across Phase 2 & Phase 3 endpoints (excluding `/api/v1/health`).
  - Exhaustive 23-endpoint matrix verifying anonymous (`401`), MFA-pending (`pending_challenge` & `pending_setup` `401`), wrong-role (`staff`, `branch_manager`, cross-branch `hr` `403`), central CSRF (`403`), NUL-byte (`400`), and pagination-cap (`pageSize > 100` `400`).
  - Deterministic lock-waiter regression tests for live-actor checks on `createRole`, `updateRole`, `deleteRole`, and `assignUserRole`.
  - Real SQL query-count O(1) "no N+1" verification on `/branches`, `/staff`, `/roles`, `/users/:userId/roles`, and `/audit-logs` as dataset size grows.
  - Static module-boundary verification (`modules/hr` vs `platform`) and PostgreSQL `eye_clinic_app` privilege verification across all 14 tables (`0000`–`0009`).
- **Sign-off gate:** Fresh-clone `typecheck`, full `build`, `db:migrate`, full Vitest suite, and `npm audit --omit=dev`.
