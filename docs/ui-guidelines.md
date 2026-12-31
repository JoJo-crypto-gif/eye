# Eye Clinic ERP — UI & UX Screen-Building Guidelines

All frontend work in `web/` follows two companion documents:

- **[`web/DESIGN.md`](../web/DESIGN.md)** — Single source of truth for **colours, typography, spacing, shapes, elevation, and component styling** (implemented as CSS custom properties in [`web/src/styles/tokens.css`](../web/src/styles/tokens.css)). Never hardcode hex colours or duplicate token values outside `tokens.css`.
- **This document (`docs/ui-guidelines.md`)** — How to **build screens**: action hierarchy, forms, directory tables, native `<dialog>` modals, loading/empty/error/toast states, accessibility, Transitions.dev motion rules, `/settings` preferences, and responsive checkpoints.

Readability, speed, keyboard navigation, and accessible contrast come first. Never rely on colour alone to convey meaning.

---

## 1. Applying Design Tokens & Accessibility Basics

Refer to [`web/DESIGN.md`](../web/DESIGN.md) for all colour hex values, font families, type scale, radii, elevation, and component anatomy. When implementing screens:

- **Token discipline:** Consume semantic variables from [`web/src/styles/tokens.css`](../web/src/styles/tokens.css). Primary buttons (`.btn--primary`) use `--brand-orange-btn` with bold `--on-brand-orange` text — reserve `--brand-orange` for the clinic logo emblem, toggles, progress bars, and graphic accents.
- **No external font CDNs:** Keep fonts self-hosted under `web/src/styles/fonts/` with their SIL OFL 1.1 licences mirrored in `web/public/fonts/` so production `dist/` builds ship them for offline/clinic-LAN use.
- **Never colour alone:** Pair every error, warning, success, info, and neutral state with explicit text plus a distinct icon or indicator shape (and `role="alert"` for blocking errors).
- **Numerals & prose:** Apply `tabular-nums` (`font-variant-numeric: tabular-nums`) to counts, codes, phone numbers, pagination totals, KPIs, and timestamps. Cap descriptive prose at `max-width: 65ch`.
- **Browser UI theming:** Wire `color-scheme`, `accent-color: var(--brand-orange)`, `::selection`, `caret-color`, and `scrollbar-color` from tokens, keeping the default accessible `scrollbar-width: auto`.

---

## 2. Actions & Button Behaviour

See [`web/DESIGN.md`](../web/DESIGN.md#components) for button, filter pill, and row menu visual specifications.

- **One primary CTA per view or dialog:** Use `.btn--primary` (`--brand-orange-btn` with bold white text) only for the single primary creation or confirmation action. Pair it with `.btn--secondary`, `.btn--danger`, `.btn--ghost`, or `.btn--link` for lower-emphasis actions.
- **Directory table row actions (`RowActionsMenu`):** Consolidate per-row table actions inside `RowActionsMenu` (`web/src/components/RowActionsMenu.tsx`) — a vertical three-dots (`⋮`) button opening a Transitions.dev `05-menu-dropdown` portaled to `document.body` so scroll containers and row transforms never clip it. Keep destructive actions separated below `<hr aria-hidden="true">`, explain disabled items via `disabledReason`, and preserve full `ArrowDown` / `ArrowUp` / `Home` / `End` / `Escape` keyboard navigation.
- **Tactile & loading states:**
  - Attach `.t-press` (`.t-press--icon` on icon-only buttons) and `.t-focus-ring` to interactive buttons.
  - Use `.t-loading-btn` (`data-state="idle|loading|done"`, `aria-busy="true"`) or inline `.t-spinner` on async submits so buttons keep stable width while working.
  - Gate all `:hover` styles behind `@media (hover: hover) and (pointer: fine)` so touch taps never leave sticky hover states.
- **Security reminder:** Hiding or disabling a button or menu item is UX only — the server enforces every permission and branch check.

---

## 3. Forms & Inputs

- **Floating labels (Transitions.dev `42-floating-label`):** Use `FloatingField` / `FloatingSelectField` (`web/src/components/FloatingField.tsx`) and `PasswordField` wired to `.t-float-field`, `.t-float-input`, and `.t-float-label` (`placeholder=" "` so CSS `:placeholder-shown`, `:focus-within`, and `:autofill` drive the label lift cleanly without JS). Native `<select>` and `type="date"` inputs stay lifted via `.t-float-field--always-lifted`.
- **Labels, hints & errors:** Mark required fields with `<span aria-hidden="true">*</span>` alongside native `required`; connect hints and validation errors via `aria-describedby`. Keep phone input font size `>= 16px` (`max(1rem, 1em)`) to prevent mobile Safari zoom.
- **Focus & validation:**
  - Focus borders switch instantaneously (`0ms`, never tweened) and pair with `.t-focus-ring` on `:focus-visible`.
  - Optional valid-state confirmation uses `.t-float-help` / `data-valid`.
  - Invalid inputs set `aria-invalid="true"`, render `.field-error` (`role="alert"`), and trigger `.t-input.is-shaking` on failed submit only (never while typing).
- **Specialized controls:**
  - **Select dropdowns:** Use `SelectDropdown` (`web/src/components/SelectDropdown.tsx`) directly in toolbars and via `FloatingSelectField` in forms, wired to Transitions.dev `05-menu-dropdown` with viewport auto-flip, `role="combobox"` + `role="listbox"` / `role="option"`, full arrow/Home/End/Escape/type-ahead keyboard support, instant keyboard highlight, and checkmark on the active option.
  - **Password visibility:** Use `PasswordField` with `.t-icon-swap`, `aria-pressed`, and a visually hidden screen-reader notice.
  - **Switches:** Use `ToggleSwitch` (`.t-toggle`, `role="switch"`, `aria-checked`, `data-on="true|false"`, `.is-init` set on first interaction so initial mount never animates).
  - **Checkboxes:** Accessible native `<input type="checkbox">` or `.t-check` stroke-draw checkboxes with `accent-color: var(--brand-orange)`.
  - **Segmented controls:** Use `SlidingTabs` (`.t-tabs`) or `role="radiogroup"` option button groups with roving `tabIndex` and `ArrowLeft` / `ArrowRight` navigation.

---

## 4. Tables & Directory Screens

Applies to Branches, Staff, Roles, Audit Log, and future modules (see [`web/DESIGN.md`](../web/DESIGN.md#components) for Floating Strips row styling):

- **Semantic accessible `<table>`:** Always keep `<table className="data-table">` with `<caption className="visually-hidden">`, `<th scope="col">`, and `<th scope="row">`, wrapped in `<div tabIndex={0} role="region" aria-labelledby="..." className="table-wrapper t-focus-ring">`.
- **Alignment & scannability:** Explicitly set `text-align: start` on every `<th>` and `<td>` (except right-aligned `.col-actions`), use `tabular-nums` for numeric/code/timestamp columns, and pair staff names with their circular initials monogram (`.staff-avatar`) and monospace code.
- **Toolbar & pagination composition:** Place status filter pills and search/select controls inside `.directory-toolbar` above the strips (keep `.directory-panel` as `display: block`), with a borderless `.directory-footer` below, `.skel-card-row` loading skeletons, and an `.empty-state` card when no records match.
- **Responsive phone cards (`@container (width < 600px)`):** Collapse each row strip into a stacked key-value card with `overflow: visible` on `.table-wrapper` so phones never show a nested vertical scrollbar.

---

## 5. Native `<dialog>` Modals & Mobile Drawer

- **Modals:** Use native `<dialog className="app-dialog t-modal">` opened via `showModal()` (do not add redundant `role="dialog"` or `aria-modal`).
  - Place `autoFocus` on the safe `Cancel` button for destructive confirmations (`ConfirmDialog`), or on the first input for form dialogs (`BranchFormDialog`, `StaffFormDialog`, `RoleFormDialog`, `ReauthDialog`).
  - Intercept `cancel` (Escape) cleanly when not busy, and close via `.is-closing` + `readMotionTokenMs('--modal-close-dur', 150)` so minified CSS durations parse accurately.
  - Sync `::backdrop` fade timing with `.t-modal`.
- **Mobile navigation drawer:** `#mobile-nav-drawer` uses native `<dialog>` with scroll-snap swipe, scroll-driven backdrop opacity (with scroll-listener fallback), `IntersectionObserver` state tracking, and full-width `100%` box sizing so the sheet never clips at the viewport edge.

---

## 6. Loading, Empty, Error, Warning & Toast States

- **Loading:**
  - Short waits / session checks: quiet `.t-spinner` (`role="status"`, `aria-live="polite"`).
  - Data lists & panels: layout-preserving `.t-skel` / `.skel-card-row` skeletons so content never jumps on load.
- **Empty:** Use `.empty-state` with a neutral icon, plain-language explanation, and an optional next action. Never show an empty-list message when a network or server error occurred — show the error alert with a `Retry` button instead.
- **Errors & persistent warnings:** Use inline `AlertBanner` (`.alert--error` with `role="alert"`, or `.alert--warn`) for blocking errors, failed invite emails, session-change notices, and outcomes that need a follow-up step (such as an invited staff member's email changing, a reactivated staff member needing roles re-granted, or a branch transfer reminding HR that role assignments do not move). Never auto-dismiss errors or warnings that require user action.
- **Transient confirmation toasts:** Use `ToastProvider` / `useToast()` (`web/src/components/ToastProvider.tsx`) for plain confirmations (save, create, update, delete, deactivate, reset).
  - Top-center `.toast-viewport` (max 4 visible, newest first) using Transitions.dev `22-toast` (`.t-toast` / `.is-open`).
  - Keep both live regions (`role="status"` / `aria-live="polite"` and `role="alert"` / `aria-live="assertive"`) mounted even when empty so assistive technologies announce every toast reliably.
  - Pause auto-dismiss (`4.5s` success/info, `7s` warn/error) while hovered or keyboard-focused, allow immediate dismiss via `×` or `Escape`, and clear all toasts on sign-out or session expiry.
- **Status badges (`.status-badge`):** Always combine semantic `data-state` (`ok`, `warn`, `error`, `info`, `neutral`, `loading`) with clear label text (distinct indicator shapes are defined in [`web/DESIGN.md`](../web/DESIGN.md#components)).

---

## 7. Transitions.dev Motion Policy

All motion tokens and recipes live in [`web/src/styles/transitions.css`](../web/src/styles/transitions.css), built from `.agents/skills/transitions-ds/` and `.agents/skills/transitions-dev/`:

- **Semantic tokens:** Consume `--motion-*` tokens rather than ad-hoc durations or easing curves.
- **Asymmetry:** Opens are inviting; closes get out of the way faster. Symmetric motions (`tabs`, `icon-swap`, `accordion`) share one duration both ways.
- **What never animates:** Focus rings, input focus borders, theme/appearance switches, keyboard menu item highlights, disabled toggles, and `transition: all`.
- **Reduced motion:** Every animated recipe keeps both `@media (prefers-reduced-motion: reduce)` **and** `html[data-motion="reduced"]` guards. `html[data-motion="system"]` (default) follows the OS flag; `html[data-motion="full"]` enables motion explicitly when requested by the user.

---

## 8. Settings (`/settings`) & Accessibility Preferences

Every authenticated user has access to **Settings** (`/settings`) organized into three sections (`Appearance`, `Accessibility`, `Account`). User preferences apply as `data-*` attributes on `<html>`:

- `data-theme="light" | "dark" | "system"`
- `data-contrast="standard" | "high"` (also supports OS `prefers-contrast: more`)
- `data-radius="rounded" | "subtle" | "sharp"` (default `rounded`)
- `data-size="compact" | "default" | "large"`
- `data-density="comfortable" | "compact"`
- `data-layout-width="full" | "boxed"`
- `data-underline-links="true" | "false"`
- `data-motion="system" | "full" | "reduced"`

**Security boundary:** Persist **only** those non-sensitive enum values, validated against strict allowlists in `web/src/features/settings/preferences.ts` using IndexedDB with an in-memory fallback — never `localStorage` or `sessionStorage`, and never any auth, session, CSRF, or user PII.

---

## 9. Responsive Checkpoints

Verify every new or updated screen at both widths before considering work complete:

- **Phone (`390×844`):** Compact single-row topbar, full-width stacked actions where appropriate, swipeable navigation drawer with zero edge clipping, card-stacked tables with zero nested scrollbars, clamped portaled dropdowns, and `>= 16px` input font size.
- **Desktop (`1280×800` / `1440×900`):** Persistent collapsible left sidebar, crisp aligned floating row strips, balanced card grids (`align-items: start`), and full keyboard `Tab` / `Escape` / `Arrow` traversal.
