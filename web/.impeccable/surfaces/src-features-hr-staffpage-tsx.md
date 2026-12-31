---
version: 1
slug: "src-features-hr-staffpage-tsx"
primary_target: "src/features/hr/StaffPage.tsx"
related_targets: ["src/features/branches/BranchesPage.tsx","src/features/roles/RolesPage.tsx","src/features/audit/AuditLogPage.tsx","src/features/dashboard/DashboardPage.tsx","src/components/AppShell.tsx","src/styles/tokens.css","src/styles/index.css"]
---

# Surface Brief — Workspace Directories, Buttons & Chrome

- **Scope:** Authenticated ERP workspace surfaces (`AppShell`, `DashboardPage`, `BranchesPage`, `StaffPage`, `StaffDetailPage`, `RolesPage`, `AuditLogPage`, `SettingsPage`, `AccountSecurityPage`, and shared tokens/styles in `web/src/styles/`). Login hero photo & split layout and floating-label form inputs remain untouched.
- **Mode:** operate
- **Audience & Job:** Multi-branch clinic Administrators, HR Managers, Branch Managers, and Staff scanning high-density directories and performing rapid, safe HR/access actions on desktop and mobile.
- **User Steer:** Chose **Floating Strips** (`r1-assigned.html`) with explicit steer: *"this one with some little simplicity and soft micro animations would do"*.
- **Constraints:** `web/` + docs only; never modify `server/`, `shared/`, migrations, or auth/CSRF/WebAuthn plumbing; zero `localStorage`/`sessionStorage`; zero unapproved dependencies; keep semantic accessible `<table>`, native `<dialog>`, WCAG AA contrast, light/dark/high-contrast/density/size/radius settings, and all existing Vitest render tests passing.

## Direction contract

- **THESIS:** Replace boxy bordered grid tables and heavy rectangular chrome with detached pure-white floating row strips resting directly on a cool-mist clinic canvas, paired with quiet visual simplicity and soft Transitions.dev micro-animations — refusing both cluttered spreadsheet boxes and competing blocks of bright orange.
- **OWN-WORLD:** Clean white sidebar (`#FFFFFF`) with soft warm-orange active highlight (`#FFF2E8`, `#B83B0B` ink), cool-mist daylight canvas (`#EDF0F4`, dark `#0F1116`), detached pure-white rounded row strips (`border-radius: var(--radius-row)` via semantic `border-collapse: separate; border-spacing: 0 6px`), crisp `1px` hairline border (no one-sided stripe bar, elevation declared once), clinic-orange (`#FA6700`) logo and accents, rounded-full capsule primary `#C84B00` (`--brand-orange-btn`) bold-white CTAs and near-black `#14171C` active filter pills, soft circular staff monograms, borderless-tint dot+label status pills, and calm `.t-press` / hover micro-lift / soft reveal transitions with full reduced-motion guards.
- **STORY:** Clinic HR and reception teams scan 10+ staff, branches, roles, or audit entries per viewport at a glance, distinguish active/invited/disabled states immediately without visual noise, and act via tactile pill controls with calm, reassuring micro-feedback.
- **FIRST VIEWPORT:** Clean `240px` white sidebar on the left; lightweight top utility bar over the `#EDF0F4` mist canvas; crisp `1.625rem`–`1.75rem` Outfit heading and single bold `#C84B00` (`--brand-orange-btn`) pill primary button at top right; unified single-band floating toolbar (near-black active status pills + capsule search field + branded dropdown); quiet uppercase column headers above high-density detached white row strips with right-aligned vertical three-dots (`⋮`) row action menus; clean borderless pagination footer.
- **FORM:** Floating Strips (precision optical tray & detached row-strip system, steered toward extra simplicity and soft micro-animations), candidate 3 of 7 (Re-roll Round 1), `seed:bd52d543427f882b` (chosen sketch: `.impeccable/mocks/decision/r1-assigned.html`).
- **FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
