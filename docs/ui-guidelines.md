# Eye Clinic ERP — UI & UX Guidelines

All frontend work in `web/` follows this guide. Readability, speed, keyboard navigation, and accessible contrast come first. Use Transitions.dev motion only where it clarifies state or interaction, and never rely on colour alone to convey meaning.

---

## 1. Brand & Colour Tokens

All colours are defined in one place: [`web/src/styles/tokens.css`](../web/src/styles/tokens.css). Never hardcode hex colours inside components or page stylesheets.

> **Clinic brand orange:** `--brand-orange` uses the exact orange from the Third Eyecare & Vision Centre logo (`#FA6700`, with hover `#E55C00` and active `#D15200`), defined in one place in `web/src/styles/tokens.css`.

### Usage rules
- **Surfaces stay mostly white and neutral.** Use `--surface` (`#FFFFFF`), `--surface-canvas` (`#FAFAFA`), and `--surface-subtle` (`#F4F4F5`) in light mode, and neutral charcoal layers (`#111214`, `#18191C`, `#202226`) in dark mode.
- **Orange is reserved for focus and action:** primary buttons, the active sidebar navigation item accent, active step/toggle accents, and brand marks. Never use orange as a full-page or large card background.
- **Text & icons on brand orange use bold white (`--on-brand-orange: #FFFFFF`, `font-weight: 700`)** with matching border colour (`border-color: var(--brand-orange)`). In High Contrast light mode (`data-contrast="high"`), `--brand-orange` deepens to `#B83B0B` (`5.72:1` with `#FFFFFF`).
- **Orange text on light surfaces uses `--brand-orange-ink` (`#B83B0B`, `5.72:1`) or `--brand-orange-ink-strong` (`#9A3412`, `7.31:1`)** — always ≥ 4.5:1. In dark mode, `--brand-orange-ink` shifts to `#FDBA74` (`10.42:1`).
- **Semantic states stay visually distinct from brand orange** and always pair colour with an icon and/or clear text label:
  - **Error (cool crimson):** `--danger-ink` (`#991B1B` / dark `#FCA5A5`), paired with an error circle-X icon and `role="alert"`.
  - **Success (emerald green):** `--success-ink` (`#166534` / dark `#86EFAC`), paired with a check icon.
  - **Warning (true yellow-ochre — never warm amber/orange):** `--warn-ink` (`#713F12` on `#FEFCE8` / dark `#FDE047` on `#292209`), paired with a warning triangle icon.
  - **Info (steel blue):** `--info-ink` (`#1E40AF` / dark `#93C5FD`), paired with an info icon.

### Core Token Reference (`web/src/styles/tokens.css`)

| Category | Tokens | Light default | Dark default |
| :--- | :--- | :--- | :--- |
| **Brand** | `--brand-orange`, `--brand-orange-hover`, `--brand-orange-active` | `#FA6700`, `#E55C00`, `#D15200` | `#FA6700`, `#FF7E26`, `#E05A00` |
| **On Brand** | `--on-brand-orange` | `#FFFFFF` | `#FFFFFF` |
| **Brand Ink** | `--brand-orange-ink`, `--brand-orange-ink-strong` | `#B83B0B`, `#9A3412` | `#FDBA74`, `#FED7AA` |
| **Brand Tint** | `--brand-orange-soft`, `--brand-orange-subtle` | `#FFF7ED`, `#FFEDD5` | `#2C1A0E`, `#3B2110` |
| **Surfaces** | `--surface-canvas`, `--surface`, `--surface-subtle` | `#FAFAFA`, `#FFFFFF`, `#F4F4F5` | `#111214`, `#18191C`, `#202226` |
| **Text** | `--ink`, `--ink-secondary`, `--ink-muted` | `#111315`, `#3F3F46`, `#52525B` | `#F4F4F5`, `#D4D4D8`, `#A1A1AA` |
| **Borders** | `--border`, `--border-control`, `--border-strong` | `#E4E4E7`, `#71717A`, `#27272A` | `#2A2C32`, `#52525B`, `#A1A1AA` |
| **Focus Ring** | `--focus-ring-color`, `--focus-ring-width`, `--focus-ring-offset` | `#111315`, `2px`, `2px` | `#F4F4F5`, `2px`, `2px` |

---

## 2. Typography, Sizing & Spacing

- **Font stack:** Self-hosted **Outfit** variable sans (`web/src/styles/fonts/outfit-latin*.woff2` with SIL OFL 1.1 licence in `web/src/styles/fonts/OFL.txt` and `web/public/fonts/OFL.txt` so production `dist/` builds ship it too, weights `400–700`, zero external CDN requests, clinic-LAN/offline safe) with system fallback (`'Outfit', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif`); system monospace (`ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`) for OTP codes, TOTP setup secrets, branch codes, and recovery codes.
- **Type scale:** `--text-xs` (`0.75rem`), `--text-sm` (`0.8125rem`), `--text-base` (`0.9375rem`), `--text-md` (`1rem`), `--text-lg` (`1.125rem`), `--text-xl` (`1.25rem`), `--text-2xl` (`1.5rem`).
- **Numerals & prose:** Apply `font-variant-numeric: tabular-nums` to counts, pagination totals, timestamps, codes, and table numbers. Keep descriptive prose readable (`max-width: 65ch`).
- **Radii & elevation:** Sharp architectural geometry by default (`--radius-xs: 2px`, `--radius-sm: 3px`, `--radius-md: 4px`, `--radius-lg: 4px`), configurable in `/settings` (`Sharp` / `Subtle` / `Rounded`). Declare elevation once: crisp `1px solid var(--border)` hairline borders on cards and panels (no shadow clutter), reserving soft shadows strictly for floating dropdowns and `<dialog>` modals. Never add one-sided accent border stripes or uppercase eyebrow kickers above headings.
- **User-configurable display preferences** (via `/settings`, applied as `data-*` attributes on `<html>`, defaulting to `light` + `sharp` + `full`):
  - `data-theme="light" | "dark" | "system"`
  - `data-radius="sharp" | "subtle" | "rounded"`
  - `data-size="compact" | "default" | "large"` adjusts root font scaling (`93.75%` / `100%` / `112.5%`).
  - `data-density="compact" | "comfortable"` adjusts card padding, cell padding, and control heights.
  - `data-layout-width="full" | "boxed"` switches between full fluid width and centered `1400px` frame.

---

## 3. Buttons

- **Hierarchy:**
  - `.btn--primary`: `--brand-orange` background and matching border with `--on-brand-orange` bold white text (`font-weight: 700`). Use for the single primary action in a section or form.
  - `.btn--secondary`: `--surface` background with `--border-control` border and `--ink` text.
  - `.btn--danger`: `--danger-bg` background with `--danger-border` and `--danger-ink` text for destructive actions (disable, remove, sign out all devices).
  - `.btn--ghost` / `.btn--link`: transparent background for low-emphasis navigation or secondary cancellations.
- **Sizes:** Default (`min-height: 44px`), `.btn--sm` (`min-height: 38px–40px`), `.btn--lg` (`min-height: 48px` for primary auth actions), `.btn--full` (full width; `.btn-row--stack-mobile` stacks cleanly on phone widths).
- **Interaction & Loading:**
  - Every clickable button carries `.t-press` (scale `0.97` on press, `0.95` on icon buttons) and `.t-focus-ring` (instant keyboard-only focus ring).
  - Async submit buttons can use `.t-loading-btn` (`data-state="idle|loading|done"`, `aria-busy="true"`) or inline `.t-spinner` so buttons never change width while working.
  - Never disable hover gating: all `:hover` styles live inside `@media (hover: hover) and (pointer: fine)`.

---

## 4. Forms & Inputs

- **Floating labels (Transitions.dev `42-floating-label`):** All labeled form inputs use `FloatingField` / `FloatingSelectField` (`web/src/components/FloatingField.tsx`) and `PasswordField` wired to `.t-float-field`, `.t-float-input`, and `.t-float-label` (`placeholder=" "` so CSS `:placeholder-shown`, `:focus-within`, and `:autofill` drive the `200ms` lift cleanly without JS). Native `<select>` and `type="date"` controls keep the label lifted via `.t-float-field--always-lifted`. Required marks use `<span aria-hidden="true">*</span>` alongside native `required`; hints and errors connect via `aria-describedby`.
- **Control sizing:** Floating-label inputs use `min-height: 50px` (`52px` on auth forms, `46px` in compact density) with `20px` top padding for the lifted label and `font-size: max(1rem, 1em)` on phones to prevent mobile Safari zoom.
- **Focus & validation:**
  - Focus border switches instantly (`0ms`, never tweened) while the floating label lifts and pairs with `.t-focus-ring` on `:focus-visible`.
  - Optional valid-state confirmation uses `.t-float-help` / `data-valid` (`150ms` cross-blur swap; cross-fade only under reduced motion).
  - Invalid inputs display crimson borders (`aria-invalid="true"`), a `.field-error` message (`role="alert"`), and replay `.t-input.is-shaking` on failed submit only (never while typing).
- **Specialized controls:**
  - **Select dropdowns:** Use `SelectDropdown` (`web/src/components/SelectDropdown.tsx`) directly for filter bars and via `FloatingSelectField` for forms, wired to Transitions.dev `05-menu-dropdown` (`.t-dropdown` / `.is-open` / `.is-closing`, `250ms` enter from `0.97` scale, `150ms` exit to `0.99` scale, automatic `top-left` → `bottom-left` viewport flip). Exposes `role="combobox"` + `role="listbox"` / `role="option"`, full arrow/Home/End/Escape/type-ahead keyboard control, instant keyboard highlight (never tweened), and checkmark + bold weight on the selected option.
  - **Password visibility:** Uses `PasswordField` with Transitions.dev `.t-icon-swap` eye icon, `aria-pressed`, and a visually hidden screen-reader warning.
  - **Switches:** Use Transitions.dev `.t-toggle` (`role="switch"`, `aria-checked`, `data-on="true|false"`, `.is-init` set on first interaction so mount never animates).
  - **Checkboxes:** Accessible native `<input type="checkbox">` or `.t-check` stroke-draw checkboxes with `accent-color: var(--brand-orange)`.
  - **Segmented controls:** Use `SlidingTabs` (`.t-tabs`) with roving `tabIndex`, `ArrowLeft`/`ArrowRight` navigation, and instant first-paint pill positioning.

---

## 5. Tables & Directory Screens

Applies to Branches and all upcoming Phase 3+ directories (Staff, Roles, Audit Log):

- **Alignment:** Explicitly set `text-align: start` on every `<th>` and `<td>` (never let browser default centering apply to `<th>`). Use `tabular-nums` for numeric/date/code columns.
- **Container & sticky header:** Wrap `<table className="data-table">` in `<div tabIndex={0} role="region" aria-labelledby="..." className="table-wrapper t-focus-ring">` with a visually hidden `<caption>`, `<th scope="col">`, and `<th scope="row">`.
- **Responsive phone cards (`@container (width < 600px)`):** Tables collapse into stacked cards with `max-block-size: none` and `overflow: visible` on the wrapper so there is **never a nested vertical scrollbar** on phones. Each field row aligns label and value cleanly in a 2-column grid.
- **Toolbars & pagination:** Pair every directory with `.section-toolbar`, `.filter-bar` (`role="search"`), `.pagination-bar`, skeleton loading rows (`.t-skel`), and `.empty-state`.

---

## 6. Native `<dialog>` Modals & Mobile Drawer

- **Modals:** Use native `<dialog className="app-dialog t-modal">` opened via `showModal()` (no redundant `role="dialog"` or `aria-modal`).
  - Place `autoFocus` on the safe `Cancel` button for destructive confirmations (`ConfirmDialog`), or on the first input for form dialogs (`BranchFormDialog`, `ReauthDialog`).
  - Intercept `cancel` (Escape) cleanly when not busy; close using the `.is-closing` + `toMs('--modal-close-dur')` lifecycle so minified CSS durations (e.g. `.15s`) parse accurately.
  - Sync `::backdrop` fade timing with `.t-modal` (`250ms` in, `150ms` out).
- **Mobile navigation drawer:** `#mobile-nav-drawer` uses native `<dialog>` + scroll-snap swipe, scroll-driven backdrop opacity (with scroll-listener fallback), `IntersectionObserver` state tracking, and full-width `100%` box sizing so the sheet never clips at the viewport edge.

---

## 7. Loading, Empty, Error & Status States

- **Loading:**
  - Short waits / session checks: quiet `.t-spinner` (`role="status"`, `aria-live="polite"`).
  - Data lists & panels: layout-preserving `.t-skel` skeleton bars that cross-fade into real content so the layout never jumps.
- **Empty:** Use `.empty-state` (dashed hairline border, neutral icon, plain-language explanation, and an optional primary/secondary next action).
- **Errors & persistent warnings:** Use inline `.alert.alert--error` (`role="alert"`) or `.alert.alert--warn` with an icon and clear action text for blocking validation errors, page-load failures (with Retry), session-change notices, and outcomes that require a follow-up action (such as a failed invite email, an invited staff member's email changing and voiding old links, or a reactivated staff member needing roles re-granted). Never auto-dismiss errors or warnings that require user action.
- **Transient confirmation toasts:** Use `ToastProvider` / `useToast()` (`web/src/components/ToastProvider.tsx`) for plain transient confirmations (save/create/update/delete/deactivate/reset). Toasts appear centered at the top of the viewport (`.toast-viewport`, max 4 visible, newest first) using the Transitions.dev `22-toast` recipe (`.t-toast` / `.is-open`, asymmetric `350ms` enter / `250ms` exit with `--toast-distance: -16px` slide-down). Both live regions (`role="status"` / `aria-live="polite"` and `role="alert"` / `aria-live="assertive"`) stay mounted in the page even when empty so assistive technologies announce every notification reliably. Each toast pairs a semantic icon badge with text, pauses its auto-dismiss timer (`4.5s` success/info, `7s` warn/error) while hovered or keyboard-focused, and can be dismissed immediately via the `×` button or `Escape`.
- **Status badges (`.status-badge`):** Always pair colour with a distinct leading indicator dot/icon and clear text (`ok`, `warn`, `error`, `info`, `neutral`, `loading`). Never rely on background colour alone.

---

## 8. Transitions.dev Motion Policy

All motion tokens and recipes live in [`web/src/styles/transitions.css`](../web/src/styles/transitions.css), built from `.agents/skills/transitions-ds/` and `.agents/skills/transitions-dev/`:

- **Semantic tokens:** Components consume `--motion-*` tokens (`--motion-hover-in/out`, `--motion-press`, `--motion-release`, `--motion-overlay-enter/exit`, `--motion-swap`, `--motion-slide`, `--motion-list-*`, `--motion-ease`).
- **Asymmetry:** Opens are inviting (`250ms` dialog, `350ms` toast); closes get out of the way (`150ms` dialog, `250ms` toast). Symmetric motions (`tabs`, `icon-swap`, `accordion`) share one duration both ways.
- **What never animates:** Focus rings, input focus borders, theme/appearance switches, keyboard menu highlights, disabled toggles, and `transition: all`.
- **Reduced motion:** Every recipe keeps its `@media (prefers-reduced-motion: reduce)` guard **and** mirrors it for the user override `html[data-motion="reduced"]`. When the user explicitly sets `html[data-motion="full"]`, motion runs even if the OS flag is set; `html[data-motion="system"]` (default) follows the OS `prefers-reduced-motion` preference.

---

## 9. Settings (`/settings`)

Every authenticated user has access to **Settings** (`/settings`) in the sidebar, topbar, and mobile drawer, organized into three clear category sections via a sticky left navigation rail (horizontal category tabs on mobile):
- **Appearance:** Visual Light (default) / Dark / System theme option cards (`data-theme`), Corner style (`Sharp` / `Subtle` / `Rounded`, `data-radius`), Layout density (`Comfortable` / `Compact`, `data-density`), Workspace width (`Full` / `Boxed`, `data-layout-width`), and Live preview.
- **Accessibility:** High contrast (`data-contrast`, also supports OS `prefers-contrast: more`), Text & control size (`Compact` / `Default` / `Large`, `data-size`), Always underline navigation links (`data-underline-links`), Reduced motion (`System` / `Off` / `On`, `data-motion`), and Live preview.
- **Account:** Read-only overview of work email, server-enforced role & branch scopes, MFA factor status, and session timeout policy (`12h / 30m / 5m`), with direct links to `/account`.

**Security boundary:** Display settings store **only** those non-sensitive enum values, validated against strict allowlists in `web/src/features/settings/preferences.ts` using IndexedDB with an in-memory fallback (never `localStorage` or `sessionStorage`, and never any auth, session, CSRF, or user PII).

---

## 10. Responsive Checkpoints

Verify every new or updated screen at both widths before considering work complete:
- **Phone (`390×844`):** Compact single-row topbar, full-width stacked primary actions where appropriate, swipeable navigation drawer with zero edge clipping, card-stacked tables with zero nested scrollbars, and `>= 16px` input font size.
- **Desktop (`1280×800`):** Persistent left sidebar, crisp aligned data tables, balanced card grids (`align-items: start` to avoid tall whitespace voids), and full keyboard Tab / Escape / Arrow traversal.
