# Eye Clinic ERP — UI & UX Guidelines

All frontend work in `web/` follows this guide. Readability, speed, keyboard navigation, and accessible contrast come first. Use Transitions.dev motion only where it clarifies state or interaction, and never rely on colour alone to convey meaning.

---

## 1. Brand & Colour Tokens

All colours are defined in one place: [`web/src/styles/tokens.css`](../web/src/styles/tokens.css). Never hardcode hex colours inside components or page stylesheets.

> **Clinic brand orange:** `--brand-orange` uses the exact orange from the Third Eyecare & Vision Centre logo (`#FA6700`, with hover `#E55C00` and active `#D15200`), defined in one place in `web/src/styles/tokens.css`.

### Usage rules
- **Surfaces stay cool-mist and pure white.** Use `--surface-canvas` (`#EDF0F4`), `--surface` (`#FFFFFF`), and `--surface-subtle` (`#F3F5F8`) in light mode, and neutral charcoal layers (`#0F1116`, `#171A21`, `#202530`) in dark mode. Pure-white floating table row strips and workspace cards sit directly on the cool-mist canvas with a single whisper hairline (`--border-row`).
- **Orange is reserved for focus and primary actions:** the single primary CTA per screen (`.btn--primary`), the calm soft-orange active sidebar pill (`--brand-orange-soft` / `--brand-orange-ink`), active toggle accents, and brand marks. Status filter tabs use a near-black ink active pill (`--ink`) so they never compete with the primary orange CTA. Never use orange as a full-page or large card background.
- **Text & icons on brand orange buttons use bold white (`--on-brand-orange: #FFFFFF`, `font-weight: 700`) on `--brand-orange-btn` (`#C84B00`, `4.71:1` WCAG AA contrast; hover `#B24000`, `5.75:1`; active `#9A3400`, `6.96:1`)** with matching border colour (`border-color: var(--brand-orange-btn)`), keeping exact logo orange `--brand-orange` (`#FA6700`) for the brand emblem, icons, active accents, and toggles. In High Contrast light mode (`data-contrast="high"`), both tokens deepen to `#B83B0B` (`5.72:1` with `#FFFFFF`).
- **Orange text on light surfaces uses `--brand-orange-ink` (`#B83B0B`, `5.72:1` on `#FFFFFF`, `5.21:1` on `#FFF2E8`) or `--brand-orange-ink-strong` (`#9A3412`, `7.31:1`)** — always ≥ 4.5:1. In dark mode, `--brand-orange-ink` shifts to `#FDBA74` (`10.42:1`).
- **Semantic states stay visually distinct from brand orange** and always pair colour with a distinct leading indicator shape/icon and clear text label:
  - **Error (cool crimson):** `--danger-ink` (`#991B1B` / dark `#FCA5A5`), paired with an error circle-X icon and `role="alert"`.
  - **Success (emerald green):** `--success-ink` (`#065F46` / dark `#86EFAC`), paired with a check icon or circular dot.
  - **Warning (true yellow-ochre — never warm amber/orange):** `--warn-ink` (`#713F12` on `#FEFCE8` / dark `#FDE047` on `#292209`), paired with a warning triangle icon or rotated diamond.
  - **Info (steel blue):** `--info-ink` (`#1E40AF` / dark `#93C5FD`), paired with an info icon.

### Core Token Reference (`web/src/styles/tokens.css`)

| Category | Tokens | Light default | Dark default |
| :--- | :--- | :--- | :--- |
| **Brand** | `--brand-orange`, `--brand-orange-btn`, `--brand-orange-btn-hover` | `#FA6700`, `#C84B00`, `#B24000` | `#FA6700`, `#C84B00`, `#B24000` |
| **On Brand** | `--on-brand-orange` | `#FFFFFF` | `#FFFFFF` |
| **Brand Ink** | `--brand-orange-ink`, `--brand-orange-ink-strong` | `#B83B0B`, `#9A3412` | `#FDBA74`, `#FED7AA` |
| **Brand Tint** | `--brand-orange-soft`, `--brand-orange-subtle` | `#FFF2E8`, `#FFE4CF` | `rgba(250,103,0,0.16)`, `rgba(250,103,0,0.24)` |
| **Surfaces** | `--surface-canvas`, `--surface`, `--surface-subtle` | `#EDF0F4`, `#FFFFFF`, `#F3F5F8` | `#0F1116`, `#171A21`, `#202530` |
| **Text** | `--ink`, `--ink-secondary`, `--ink-muted` | `#14171C`, `#3F4756`, `#586173` | `#F3F4F6`, `#D1D5DB`, `#9CA3AF` |
| **Borders** | `--border`, `--border-row`, `--border-control`, `--border-strong` | `#DFE4EC`, `rgba(20,23,28,0.08)`, `#D3D9E3`, `#14171C` | `#272C38`, `rgba(255,255,255,0.08)`, `#3A4152`, `#E5E7EB` |
| **Focus Ring** | `--focus-ring-color`, `--focus-ring-width`, `--focus-ring-offset` | `#14171C`, `2px`, `2px` | `#F3F4F6`, `2px`, `2px` |

---

## 2. Typography, Sizing & Spacing

- **Font stack:** Paired self-hosted variable fonts (weights `400–700`, zero external CDN requests, clinic-LAN/offline safe):
  - **Display & brand (`--font-display`):** **Outfit** (`web/src/styles/fonts/outfit-latin*.woff2`, SIL OFL 1.1 in `web/src/styles/fonts/OFL.txt` and `web/public/fonts/OFL.txt`) for `h1`/`h2` page, card, auth, and modal headings, the clinic sidebar/auth wordmark, Dashboard KPI figures, and empty-state titles.
  - **Operational UI & tables (`--font-sans`):** **Inter** (`web/src/styles/fonts/inter-latin*.woff2`, SIL OFL 1.1 in `web/src/styles/fonts/INTER-OFL.txt` and `web/public/fonts/INTER-OFL.txt`) for body text, table rows and uppercase column headers, buttons, filter pills, status badges, navigation links, floating-label inputs, banners, toasts, and dropdown/kebab menus.
  - **Monospace (`--font-mono`):** System monospace (`ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`) for employee codes, branch codes, role slugs, OTP codes, TOTP secrets, recovery codes, and audit action tokens.
- **Type scale:** `--text-xs` (`0.75rem`), `--text-sm` (`0.8125rem`), `--text-base` (`0.9375rem`), `--text-md` (`1rem`), `--text-lg` (`1.125rem`), `--text-xl` (`1.25rem`), `--text-2xl` (`1.5rem`).
- **Numerals & prose:** Apply `font-variant-numeric: tabular-nums` to counts, pagination totals, timestamps, codes, and table numbers. Keep descriptive prose readable (`max-width: 65ch`).
- **Radii & elevation:** **Floating Strips** rounded geometry by default (`--radius-control: 9999px` capsule buttons/filter pills/search bars, `--radius-row: 11px` detached table row strips, `--radius-lg: 14px` cards and dialogs, `--radius-md: 10px` form inputs), configurable in `/settings` (`Rounded` default / `Subtle` / `Sharp`). Declare elevation once: whisper `1px solid var(--border-row)` hairline borders on floating strips and cards (no shadow clutter), reserving soft shadows strictly for floating dropdowns, toasts, and `<dialog>` modals. Never add one-sided accent border stripes or uppercase eyebrow kickers above headings.
- **Browser UI theming:** Set `color-scheme`, `accent-color: var(--brand-orange)`, `::selection`, `caret-color`, and `scrollbar-color` (≥ 3:1 thumb-vs-track contrast, keeping default accessible `scrollbar-width: auto`) from the palette tokens.
- **User-configurable display preferences** (via `/settings`, applied as `data-*` attributes on `<html>`, defaulting to `light` + `rounded` + `full`):
  - `data-theme="light" | "dark" | "system"`
  - `data-radius="rounded" | "subtle" | "sharp"`
  - `data-size="compact" | "default" | "large"` adjusts root font scaling (`93.75%` / `100%` / `112.5%`).
  - `data-density="compact" | "comfortable"` adjusts card padding, row strip padding/gap, and control heights.
  - `data-layout-width="full" | "boxed"` switches between full fluid width and centered `1400px` frame.

---

## 3. Buttons

- **Hierarchy:**
  - `.btn--primary`: capsule pill (`var(--radius-control)` in workspace; `var(--radius-md)` in auth forms) with `--brand-orange` background and matching border plus `--on-brand-orange` bold white text (`font-weight: 700`). Use for the single primary action in a section or form.
  - `.btn--secondary`: pure-white `--surface` capsule pill with `--border-control` hairline and `--ink` text for header/toolbar/dialog secondary actions.
  - **Table row actions (`RowActionsMenu`):** Every directory table row uses a compact vertical three-dots (`⋮`) kebab trigger (`.row-actions-trigger`, `32×32px` desktop / `38×38px` touch, `.t-press t-press--icon`) opening a Transitions.dev `05-menu-dropdown` (`.row-actions-menu.t-dropdown`, `250ms` open / `150ms` close, origin-aware `top-right` / `bottom-right` flip, portaled to `document.body` so table scroll overflow never clips it). Supports crisp 15px SVG icons, danger styling, disabled items with reason tooltips, `<hr aria-hidden="true">` separators, and full WAI-ARIA arrow/Home/End/Escape keyboard navigation.
  - `.btn--danger`: `--danger-bg` pill with `--danger-border` and `--danger-ink` text for destructive actions (disable, remove, sign out all devices).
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

## 5. Tables & Directory Screens (Floating Strips)

Applies to Branches, Staff, Roles, Audit Log, and future modules:

- **Detached floating row strips on semantic `<table>`:** Keep standard accessible `<table className="data-table">` markup (`<caption className="visually-hidden">`, `<th scope="col">`, `<th scope="row">`) wrapped in `<div tabIndex={0} role="region" aria-labelledby="..." className="table-wrapper t-focus-ring">`. Style `.directory-panel` framelessly directly on `--surface-canvas` with `border-collapse: separate; border-spacing: 0 var(--row-gap)` so column headers float quietly above detached pure-white `var(--radius-row)` row strips.
- **Row hover & focus:** Rows transition `background-color` and `border-color` smoothly (`--motion-hover-in` 120ms / `--motion-hover-out` 200ms) on `:hover` (inside `@media (hover: hover) and (pointer: fine)`) and `:focus-within` without shifting layout or adding one-sided accent stripes.
- **Human anchors:** Staff directory rows pair a `32px` circular initials monogram (`.staff-avatar`) with the linked staff name, monospace employee code, and work email.
- **Alignment:** Explicitly set `text-align: start` on every `<th>` and `<td>` (never let browser default centering apply to `<th>`). Use `tabular-nums` for numeric/date/code columns.
- **Responsive phone cards (`@container (width < 600px)`):** Tables collapse into stacked floating cards with `overflow: visible` on the wrapper so there is **never a nested vertical scrollbar** on phones. Each field row aligns label and value cleanly in a 2-column grid.
- **Unified floating toolbars & pagination:** Pair status filter pills (near-black `.status-tab.is-active` so tabs never compete with the primary orange CTA) with pill search/select filters inside `.directory-toolbar` above the strips, a frameless `.directory-footer` below, floating-strip `.skel-card-row` skeletons on load, and a crisp `.empty-state` card when empty.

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
