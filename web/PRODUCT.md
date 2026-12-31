# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
- **Primary users:** Multi-branch eye clinic staff at Third Eyecare & Vision Centre—Global Administrators, HR Managers, Branch Managers, and Clinic Staff—working primarily at busy desktop reception and HR desks, with occasional mobile access.
- **Core daily jobs:** Rapidly scanning, searching, and filtering branch and staff directories; onboarding staff with optional 72-hour login invites; managing branch transfers, deactivations, reactivations, and role/MFA assignments; and maintaining personal account security.

## Product Purpose
- One central ERP serving every clinic branch from a single modular system.
- HR and authentication ship first (Branches, Staff, Roles & Permissions, Account & Security, Display Settings); Inventory and clinical/patient modules come later.
- Success means reception and HR teams can scan high-density rosters and complete routine staff/branch actions fast, accurately, and safely without visual clutter or hesitation.

## Positioning
- Strict multi-branch isolation and server-enforced least-privilege access (separate `staff` and `users`, branch-scoped roles, optional logins, Argon2id, TOTP/passkeys, append-only audit trail) combined with fast, high-density daily clinic ergonomics.

## Operating Context
- High-density desktop clinic workstations under bright clinic lighting (plus a low-glare dark mode option in `/settings`), often operating on a clinic LAN where zero external font CDNs are required.
- Responsive phone support (`390×844`) for managers checking directories or account security on the move.

## Capabilities and Constraints
- **Shipped modules:** Auth & MFA (login, passkeys, TOTP, recovery codes, password reset, email change), Dashboard, Branches directory & CRUD, Staff directory, Staff detail/invites/deactivation/reactivation/login reset, Roles & Permissions CRUD & staff role assignments, Account & Security, and Display Settings (`/settings`).
- **Hard technical boundaries:** Frontend redesign stays strictly within `web/` (plus docs); never modify `server/`, `shared/`, database migrations, or auth/CSRF/WebAuthn security plumbing; never store tokens in `localStorage`/`sessionStorage`; zero unapproved dependencies; preserve existing routes, native `<dialog>` modals, and tests.
- **Preserve untouched:** Login page photo and split layout; floating-label inputs in forms/modals.
- **Density preference:** High-density—fit more rows and useful context cleanly on screen for busy reception and HR desks.

## Brand Commitments
- **Clinic name:** Third Eyecare & Vision Centre
- **Brand colours:** Exact clinic logo orange (`#FA6700`) for logo and accents, accessible action orange (`#C84B00`) with bold white text for primary buttons, white, and near-black (orange for focus, active state, and key actions—never giant backgrounds; errors, warnings, and success distinct from orange and never colour-only). See `web/DESIGN.md` for the full palette.
- **Existing assets:** Login hero photo (`web/src/features/auth/assets/login-hero.jpg`), self-hosted Outfit and Inter variable fonts (`web/src/styles/fonts/`), Transitions.dev motion recipes (`web/src/styles/transitions.css`).

## Evidence on Hand
- Real frontend implementation under `web/src/` covering all shipped auth, branch, staff, role, and settings screens.
- Fake/mock data only in development previews; never invent unshipped ERP modules (inventory, billing, appointments) as active capabilities.

## Product Principles
- **High-density clarity first:** Fit more rows and meaningful staff/branch metadata per viewport without turning cells into cluttered boxes.
- **Earned familiarity:** Standard web controls, predictable navigation, and quiet row actions so busy clinic staff act at speed without pausing.
- **Safety without friction:** Destructive or high-privilege actions confirm explicitly; persistent warnings stay visible when follow-up action is needed; transient confirmations clear themselves cleanly.
- **Accessible under real clinic conditions:** Strong WCAG AA contrast, full keyboard navigation, visible focus rings, and full respect for reduced-motion preferences.

## Accessibility & Inclusion
- WCAG AA contrast (`>= 4.5:1` text, `>= 3:1` UI controls), keyboard-first traversal (`Tab`, `Arrow`, `Escape`), screen-reader live regions, never relying on colour alone, and user-configurable light/dark, high-contrast, text-size, and reduced-motion preferences in `/settings`.
