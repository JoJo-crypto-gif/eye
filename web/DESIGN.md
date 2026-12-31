---
name: Third Eyecare & Vision Centre
description: Floating Strips ERP design system—detached pure-white row strips on a cool-mist daylight canvas, capsule controls, calm micro-animations, and strict clinic-orange focus.
colors:
  clinic-orange: "#fa6700"
  action-orange: "#c84b00"
  action-orange-hover: "#b24000"
  action-orange-active: "#9a3400"
  brand-ink: "#b83b0b"
  brand-ink-strong: "#9a3412"
  brand-wash: "#fff2e8"
  brand-wash-hover: "#ffe4cf"
  brand-border: "#fdba74"
  on-brand: "#ffffff"
  mist-canvas: "#edf0f4"
  strip-white: "#ffffff"
  surface-subtle: "#f3f5f8"
  surface-hover: "#e6eaf0"
  row-hover-tint: "#fffcfa"
  obsidian-ink: "#14171c"
  slate-secondary: "#3f4756"
  slate-muted: "#586173"
  hairline-border: "#dfe4ec"
  row-hairline: "rgba(20, 23, 28, 0.08)"
  row-hover-border: "rgba(250, 103, 0, 0.36)"
  control-border: "#d3d9e3"
  control-border-hover: "#9ca6b8"
  success-ink: "#065f46"
  success-wash: "#ecfdf5"
  success-dot: "#10b981"
  warn-ink: "#713f12"
  warn-wash: "#fefce8"
  warn-dot: "#ca8a04"
  danger-ink: "#991b1b"
  danger-text: "#b91c1c"
  danger-wash: "#fef2f2"
  danger-wash-hover: "#fee2e2"
  danger-border: "#fecaca"
  danger-dot: "#dc2626"
  info-ink: "#1e40af"
  info-wash: "#eff6ff"
  info-dot: "#2563eb"
  neutral-ink: "#475162"
  neutral-wash: "#f1f4f8"
  neutral-dot: "#7a8496"
  dark-canvas: "#0f1116"
  dark-strip: "#171a21"
  dark-ink: "#f3f4f6"
  dark-brand-ink: "#fdba74"
typography:
  page-title:
    fontFamily: "'Outfit', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1.625rem"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.025em"
  section-heading:
    fontFamily: "'Outfit', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.015em"
  card-title:
    fontFamily: "'Outfit', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.01em"
  body:
    fontFamily: "'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
  control:
    fontFamily: "'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "0em"
  label:
    fontFamily: "'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "0em"
  table-header:
    fontFamily: "'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.6875rem"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "0.055em"
  mono-code:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
    fontSize: "0.71875rem"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "0em"
    fontFeature: '"tnum"'
rounded:
  xs: "6px"
  sm: "8px"
  md: "10px"
  row: "11px"
  lg: "14px"
  control: "9999px"
  pill: "9999px"
spacing:
  row-gap: "0.375rem"
  cell-y: "0.625rem"
  cell-x: "1rem"
  card: "1.25rem"
  stack: "1rem"
  grid: "0.875rem"
  control-sm: "2.125rem"
  control: "2.375rem"
  control-lg: "2.75rem"
  topbar-h: "3.375rem"
  sidebar-w: "15rem"
  sidebar-w-mini: "4rem"
components:
  button-primary:
    backgroundColor: "{colors.action-orange}"
    textColor: "{colors.on-brand}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "0.4375rem 1.0625rem"
    height: "{spacing.control}"
  button-primary-hover:
    backgroundColor: "{colors.action-orange-hover}"
    textColor: "{colors.on-brand}"
  button-primary-active:
    backgroundColor: "{colors.action-orange-active}"
    textColor: "{colors.on-brand}"
  button-secondary:
    backgroundColor: "{colors.strip-white}"
    textColor: "{colors.obsidian-ink}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "0.4375rem 1.0625rem"
    height: "{spacing.control}"
  button-secondary-hover:
    backgroundColor: "{colors.surface-subtle}"
    textColor: "{colors.obsidian-ink}"
  button-tonal:
    backgroundColor: "{colors.surface-subtle}"
    textColor: "{colors.slate-secondary}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    padding: "0.25rem 0.75rem"
    height: "1.875rem"
  button-tonal-hover:
    backgroundColor: "{colors.obsidian-ink}"
    textColor: "{colors.strip-white}"
  button-tonal-accent-hover:
    backgroundColor: "{colors.brand-wash}"
    textColor: "{colors.brand-ink}"
  button-tonal-danger-hover:
    backgroundColor: "{colors.danger-wash}"
    textColor: "{colors.danger-ink}"
  row-actions-trigger:
    backgroundColor: "transparent"
    textColor: "{colors.slate-muted}"
    rounded: "{rounded.control}"
    width: "2rem"
    height: "2rem"
  row-actions-trigger-open:
    backgroundColor: "{colors.obsidian-ink}"
    textColor: "{colors.strip-white}"
  row-actions-menu:
    backgroundColor: "{colors.strip-white}"
    textColor: "{colors.slate-secondary}"
    typography: "{typography.control}"
    rounded: "{rounded.lg}"
    padding: "0.3125rem"
  filter-pill:
    backgroundColor: "{colors.strip-white}"
    textColor: "{colors.slate-secondary}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "0 0.875rem"
    height: "{spacing.control-sm}"
  filter-pill-active:
    backgroundColor: "{colors.obsidian-ink}"
    textColor: "{colors.strip-white}"
  floating-row-strip:
    backgroundColor: "{colors.strip-white}"
    textColor: "{colors.slate-secondary}"
    typography: "{typography.body}"
    rounded: "{rounded.row}"
    padding: "0.625rem 1rem"
  floating-row-strip-hover:
    backgroundColor: "{colors.row-hover-tint}"
    textColor: "{colors.obsidian-ink}"
  status-pill-ok:
    backgroundColor: "{colors.success-wash}"
    textColor: "{colors.success-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0.21875rem 0.625rem"
  status-pill-warn:
    backgroundColor: "{colors.warn-wash}"
    textColor: "{colors.warn-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0.21875rem 0.625rem"
  status-pill-error:
    backgroundColor: "{colors.danger-wash}"
    textColor: "{colors.danger-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0.21875rem 0.625rem"
  status-pill-info:
    backgroundColor: "{colors.info-wash}"
    textColor: "{colors.info-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0.21875rem 0.625rem"
  status-pill-neutral:
    backgroundColor: "{colors.neutral-wash}"
    textColor: "{colors.neutral-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0.21875rem 0.625rem"
  floating-input:
    backgroundColor: "{colors.strip-white}"
    textColor: "{colors.obsidian-ink}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "1.25rem 0.875rem 0.375rem"
    height: "3.125rem"
  sidebar-nav-item:
    backgroundColor: "transparent"
    textColor: "{colors.slate-secondary}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    padding: "0.4375rem 0.75rem"
    height: "{spacing.control}"
  sidebar-nav-item-active:
    backgroundColor: "{colors.brand-wash}"
    textColor: "{colors.brand-ink}"
  sidebar-nav-item-active-hover:
    backgroundColor: "{colors.brand-wash-hover}"
    textColor: "{colors.brand-ink-strong}"
---

# Design System: Third Eyecare & Vision Centre

## Overview

**Creative North Star: "Floating Strips"**

`web/DESIGN.md` is the canonical source for colours, typography, spacing, shapes, elevation, and component styling across `web/` (implemented in `web/src/styles/tokens.css`). Pair it with `docs/ui-guidelines.md` for screen-building rules (forms, tables, dialogs, loading/error/toast states, accessibility, motion, and responsive checkpoints).

Floating Strips treats every clinical ERP directory like a calibrated optical tray under bright reception daylight: crisp, detached pure-white record strips resting directly on a cool-mist canvas with quiet visual restraint. Instead of boxing rows into dense spreadsheet grids or decorating chrome with competing blocks of orange, the interface lets horizontal breathing room, subtle `1px` hairlines, and clean typographic hierarchy do the scanning work so multi-branch administrators and HR teams move at speed without visual fatigue.

Every interactive control carries soft, purposeful micro-animation grounded in Transitions.dev recipes—tactile press compression, gentle `-1px` row hover elevation with warm perimeter highlighting, smooth origin-aware dropdown menus, and instant keyboard focus borders—while honoring both OS `prefers-reduced-motion` and the explicit in-app reduced-motion toggle. The system deliberately refuses boxy outer table wrappers, drop shadows on resting cards or rows, one-sided decorative accent stripes, giant orange background washes, and external font CDNs.

**Key Characteristics:**
- Pure-white detached row strips (`11px` radius, `6px` vertical spacing) resting directly on a cool-mist canvas (`#edf0f4` light, `#0f1116` dark)
- Disciplined clinic-orange accent hierarchy separating emblem orange (`#fa6700`), WCAG AA capsule action orange (`#c84b00`), and accessible link ink (`#b83b0b`)
- Capsule (`9999px`) buttons, filter pills, search inputs, and sidebar active items paired with rectangular (`10px`) floating-label form inputs inside auth screens and dialogs
- Borderless soft-tint status pills pairing distinct hues with non-colour indicator shapes (circle, diamond, square)
- Paired self-hosted variable typography: **Outfit** (`400–700`) for brand wordmark, headings, and KPI figures; **Inter** (`400–700`) for crisp tables, controls, and forms; and tabular monospace for codes
- Complete user-configurable appearance in `/settings` (Light/Dark/System, High Contrast, Compact/Default/Large text, Comfortable/Compact density, Rounded/Subtle/Sharp corners, Full/Boxed width, Motion)

## Colors

A daylight-first clinical palette pairing a cool-mist backdrop and pure-white strips with obsidian ink, one disciplined clinic-orange accent family, and four hue-distinct semantic status signals.

### Primary
- **Clinic Orange** (`#fa6700`, `--brand-orange`): Exact clinic emblem fill (`.brand-mark`), active toggle tracks, progress bars, checkbox accents, active settings navigation icons, and text carets. Never used behind normal-size white body text.
- **Action Orange** (`#c84b00`, `--brand-orange-btn`): Accessible primary button fill delivering `>= 4.71:1` contrast with bold white ink (`#ffffff`), stepping to **Action Orange Hover** (`#b24000`) on pointer hover and **Action Orange Active** (`#9a3400`) on press.
- **Brand Ink** (`#b83b0b`, `--brand-orange-ink`): Accessible warm-orange text (`5.72:1` on `#ffffff`, `5.21:1` on `#fff2e8`) for links, active sidebar labels, tonal accent row buttons, and focused floating labels; deepens to **Brand Ink Strong** (`#9a3412`, `7.31:1` on white) on hover.
- **Brand Wash & Subtle** (`#fff2e8` `--brand-orange-soft`, `#ffe4cf` `--brand-orange-subtle`, `#fdba74` `--brand-orange-border`): Soft warm-orange highlight for the active sidebar navigation pill, active-login staff monograms, selected dropdown options, text selection, and high-contrast active borders.

### Neutral
- **Cool-Mist Canvas** (`#edf0f4`, `--surface-canvas` / `--surface-topbar`): Daylight workspace backdrop behind detached floating row strips, cards, and the sticky utility topbar.
- **Strip White** (`#ffffff`, `--surface`): Pure-white floating row strips, desktop sidebar rail, KPI and security cards, form inputs, and modal dialogs.
- **Subtle & Hover Surfaces** (`#f3f5f8` `--surface-subtle`, `#e6eaf0` `--surface-hover`, `#fffcfa` `--surface-row-hover`): Quiet tonal row buttons at rest, pill count badges, code pills, sidebar search fill, ghost hovers, and warm-white row hover washes.
- **Obsidian & Slate Ink** (`#14171c` `--ink`, `#3f4756` `--ink-secondary`, `#586173` `--ink-muted`): High-contrast primary headings and active filter pills (`17.85:1` on white), secondary table cell text, and muted metadata/column headers (`6.13:1` on white, `5.38:1` on mist canvas).
- **Hairlines & Control Borders** (`#dfe4ec` `--border`, `rgba(20, 23, 28, 0.08)` `--border-row`, `rgba(250, 103, 0, 0.36)` `--border-row-hover`, `#d3d9e3` `--border-control`, `#9ca6b8` `--border-control-hover`): Structural dividers, detached row perimeters, warm row-hover borders, and interactive control outlines.
- **Low-Glare Dark Appearance** (`#0f1116` canvas, `#171a21` strips, `#202530` subtle, `#f3f4f6` ink, `#9ca3af` muted, `#fdba74` brand ink): Activated via `[data-theme='dark']` or OS dark preference under `[data-theme='system']`; High Contrast (`[data-contrast='high']`) deepens text to `#000000` / `#ffffff`, widens focus rings to `3px`, and restores crisp `1px` borders on status pills and tonal buttons.

### Semantic Status
- **Success Emerald** (`#065f46` ink, `#ecfdf5` wash, `#10b981` dot): Active staff/branches, active logins, API health OK, and confirmation banners.
- **Warning Yellow-Ochre** (`#713f12` ink, `#fefce8` wash, `#ca8a04` rotated diamond): Pending invites, MFA off notices, recovery code warnings, and branch-transfer reminders—deliberately yellow-ochre rather than orange.
- **Danger Crimson** (`#991b1b` ink, `#b91c1c` field error text, `#fef2f2` wash, `#fee2e2` hover, `#fecaca` border, `#dc2626` square): Disabled logins, failed/denied audit outcomes, destructive confirmations, and validation errors.
- **Info Steel Blue** (`#1e40af` ink, `#eff6ff` wash, `#2563eb` dot): Required MFA role policies, transfer indicators, and informational notices.
- **Neutral Slate** (`#475162` ink, `#f1f4f8` wash, `#7a8496` dot): Inactive records, staff without logins, optional MFA, and loading states.

### Named Rules
**The Single Orange Voice Rule.** Use `#fa6700` strictly for the clinic emblem, active toggles, progress meters, and focus accents; use `#c84b00` exclusively for the single primary capsule CTA per page header or dialog and `#b83b0b` on `#fff2e8` for the active navigation pill; never flood headers, banners, or row strips with orange backgrounds.

**The Distinct Semantic Signal Rule.** Never reuse clinic orange for warnings or errors; encode every status in its own hue family (emerald success, yellow-ochre warning, crimson error, steel-blue info, slate neutral) paired with both explicit label text and distinct marker geometry (circle, rotated diamond, or square).

## Typography

**Display / Body / Label-Mono Fonts:** Self-hosted **Outfit** (`--font-display`, weights `400–700`, local Latin and Latin-Ext WOFF2) anchors the clinic wordmark, page/card/modal/auth headings, and large Dashboard KPI figures with warm geometric character. Self-hosted **Inter** (`--font-sans`, weights `400–700`, local Latin and Latin-Ext WOFF2) drives all body copy, table rows, uppercase column headers, buttons, navigation, and forms with crisp screen legibility at `11px–14px` and zero external CDN requests. `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace` handles employee codes, branch codes, role slugs, keyboard shortcut hints, and audit JSON payloads.

### Hierarchy
- **Page Title** (`700`, `1.625rem` / `26px`, line-height `1.15`, tracking `-0.025em`): Workspace page headers (`.page-header-title`) and Dashboard KPI values (`.kpi-value` with tabular numerals).
- **Section Heading** (`600`, `1.0625rem` / `17px`, line-height `1.2`, tracking `-0.015em`): Native `<dialog>` titles (`.app-dialog-body h2`); auth headings step slightly larger at `1.5rem` (`24px`, `600`, `-0.025em`).
- **Card Title** (`600`, `0.9375rem` / `15px`, line-height `1.3`, tracking `-0.01em`): Dashboard and security card headers (`.security-card h2`) and compact mobile topbar titles.
- **Body** (`400`–`500`, `0.875rem` / `14px`, line-height `1.5`): Table row cells, page descriptions, sidebar navigation labels (`500`, `700` active), form inputs, and card body copy (capped at `65ch`).
- **Control** (`600`, `0.8125rem` / `13px`, line-height `1.25`): Standard capsule buttons (`700` on `.btn--primary`), status filter pills, topbar command trigger, and inline alert banners.
- **Label** (`600`, `0.75rem` / `12px`, line-height `1.3`): Status pill badges, tonal row action pills, compact buttons, KPI labels, field hints, and metadata lines.
- **Table Header** (`700`, `0.6875rem` / `11px`, line-height `1.2`, tracking `0.055em`, uppercase): Quiet column headers resting directly on the cool-mist canvas above detached row strips.
- **Mono Code** (`600`, `0.71875rem` / `11.5px`, line-height `1.3`, `tabular-nums`): Employee codes (`EMP-001`), branch codes, role slugs, audit action tokens, and `⌘K` shortcut badges.

### Named Rules
**The Tabular Roster Rule.** Apply `font-variant-numeric: tabular-nums` to every employee code, phone number, permission or user count, KPI metric, audit timestamp, status pill counter, and pagination total so figures align vertically during high-speed clinic scanning.

## Layout

The authenticated shell anchors a sticky pure-white left sidebar (`15rem` / `240px` expanded, collapsing cleanly to `4rem` / `64px` icon-only rail at `>= 64rem` / `1024px`) beside a fluid content column over the cool-mist canvas (`#edf0f4`). Below `64rem`, the sidebar moves into a native `<dialog>` scroll-snap swipe drawer (`min(18rem, 84dvw)`) toggled from the sticky `54px` (`3.375rem`) utility topbar. Main content centers up to `96rem` (`1536px`) with `1rem 0.875rem 2.25rem` padding on mobile expanding to `1.5rem 2rem 3rem` at `>= 48rem` (`768px`); users can optionally constrain the entire frame to `87.5rem` (`1400px`) via `/settings` Boxed width.

Directory screens (`Staff`, `Branches`, `Roles`, `Audit Log`) stack vertically with `1rem` (`--gap-stack`) rhythm: a `PageHeader` with at most one primary CTA on the right, optional banners, a unified single-band `.directory-toolbar` (status filter pills left, capsule search and branch select right at `>= 68rem`), a frameless `.directory-panel` housing detached floating row strips separated by `0.375rem` (`6px`) vertical gaps (`border-collapse: separate; border-spacing: 0 var(--row-gap)`), and a borderless pagination footer. Inside `.table-wrapper`, an inline-size container query (`@container (width < 600px)`) collapses each floating row strip into a stacked key-value card with CSS-labeled rows so mobile rosters stay scannable without horizontal scrolling.

The unauthenticated login experience preserves its dedicated `50/50` split screen at `>= 56rem` (`896px`)—sticky clinic hero photo on the left, clean `24rem` (`30rem` wide) form column on pure white on the right.

**Density & Scale Settings:** Compact density (`[data-density='compact']`) tightens row gaps from `6px` to `4px`, cell vertical padding from `10px` to `7px`, card padding from `20px` to `15px`, and standard control height from `38px` to `34px`. Text scale presets adjust root `font-size` across `93.75%` (Compact), `100%` (Default), and `112.5%` (Large).

**Observed Breakpoints:**
- `32rem` (`512px`): Item list rows switch from wrapped to single-line nowrap.
- `34rem` (`544px`): Modal `.form-row-2` switches from 1 column to 2 columns.
- `36rem` (`576px`): KPI grid switches to 2 columns; Settings theme swatches switch to 3 columns.
- `600px` (`@container (width < 600px)`): Directory floating row strips collapse into stacked mobile cards.
- `40rem` (`640px`): Topbar command-palette button (`⌘K`) appears; mobile page title hides.
- `48rem` (`768px`): Topbar and main horizontal padding widen to `2rem`; page header aligns horizontally; user menu displays email and primary role.
- `52rem` (`832px`): Topbar API health pill appears.
- `56rem` (`896px`): Auth split-screen activates; Dashboard/Account grids switch to 2 columns; 3-card KPI strip locks to 3 columns; Settings left rail pins sticky.
- `64rem` (`1024px`): Persistent collapsible desktop sidebar replaces mobile swipe drawer button.
- `68rem` (`1088px`): 4-column KPI grid activates; directory search bar right-aligns beside status pills.

## Elevation & Depth

Resting workspace surfaces rely strictly on daylight tonal separation and crisp `1px` hairlines—never box shadows. Pure-white floating row strips, KPI cards, and security panels lift visually off the cool-mist `#edf0f4` canvas without fuzzy grey halos, keeping high-density clinic rosters crisp under bright overhead lighting. Elevation shadows appear exclusively on transient floating layers (dropdowns, toasts, modal dialogs, and the mobile navigation drawer).

**Shadow Vocabulary:**
- **Resting Strips & Cards** (`none`, `--shadow-card`): Zero shadow on `.data-table tbody tr`, `.kpi-card`, `.security-card`, and buttons; separation is declared once via surface contrast plus `1px solid var(--border-row)`.
- **Sliding Tab Active Pill** (`0 1px 2px rgba(20, 23, 28, 0.08)` light / `0 1px 2px rgba(0, 0, 0, 0.36)` dark, `--tabs-pill-shadow`): Subtle lift inside segmented tab tracks.
- **Dropdown & Toast Overlay** (`0 12px 30px -8px rgba(20, 23, 28, 0.14), 0 2px 6px rgba(20, 23, 28, 0.06)` light / `0 14px 32px -6px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.06)` dark, `--shadow-dropdown`): Table row action menus, user account menu, branded select option menus, and top-center notification toasts.
- **Modal Dialog & Mobile Drawer** (`0 24px 56px -12px rgba(20, 23, 28, 0.26), 0 4px 12px rgba(20, 23, 28, 0.08)` light / `0 24px 60px rgba(0, 0, 0, 0.68)` dark, `--shadow-dialog`): Native `<dialog>` overlays and mobile drawer sheet over `rgba(15, 18, 24, 0.5)` (`rgba(0, 0, 0, 0.72)` dark) backdrop.

### Named Rules
**The Single Hairline Rule.** Separate detached pure-white row strips (`#ffffff`) and workspace cards from the cool-mist canvas (`#edf0f4`) using surface contrast plus one crisp `1px` perimeter hairline (`rgba(20, 23, 28, 0.08)`); never stack drop shadows or one-sided accent stripe bars onto rows or cards, and reserve elevation shadows strictly for menus, toasts, and dialogs.

## Shapes

Floating Strips contrasts fully rounded capsule controls (`9999px`) against gently rounded floating strips (`11px`), cards/dialogs (`14px`), and rectangular form inputs (`10px`) so interactive actions read unmistakably apart from data containers and editable fields.

- **Pill & Capsule Controls (`9999px`, `--radius-control` / `--radius-pill`):** Primary, secondary, and tonal buttons, status filter pills, directory search fields and dropdown triggers, sidebar links, segmented option groups, status badges, circular staff/user avatars, and toggle switches.
- **Detached Row Strips (`11px`, `--radius-row`):** Applied via `:first-child` (`border-start-start-radius` / `border-end-start-radius`) and `:last-child` (`border-start-end-radius` / `border-end-end-radius`) on semantic `<table>` rows and matching skeleton row cards.
- **Cards, Menus & Dialogs (`14px`, `--radius-lg`):** KPI cards, security cards, empty states, dropdown panels, notification toasts, and native `<dialog>` containers.
- **Form Fields & Brand Mark (`10px`, `--radius-md`):** Floating-label inputs, textareas, inline alerts, dashed status insets, the square ophthalmic brand emblem, and auth panel submit buttons (`.auth-form-panel .btn` intentionally stays rectangular `10px`).
- **Compact Tags & Menu Rows (`6px` `--radius-xs`, `8px` `--radius-sm`):** Monospace code pills (`6px`), inline `<code>`, progress bars, dropdown menu items (`8px`), and skeleton bars.

Corner Style presets in `/settings` swap `--radius-control` and `--radius-row` cleanly across **Rounded** (default: `9999px` / `11px`), **Subtle** (`8px` / `8px`), and **Sharp** (`4px` / `4px`), while permanently circular indicators (`--radius-pill`: status badges, avatars, toggles) remain rounded.

## Components

### Primary Button (`.btn--primary`)
Single high-contrast capsule CTA reserved for the primary creation or confirmation action in a page header or dialog.
- **Shape & Padding:** Full capsule (`9999px` in Rounded default; `10px` on auth forms), `min-height: 2.375rem` (`2.125rem` for `.btn--sm` in page headers, `2.75rem` `.btn--lg`), padding `0.4375rem 1.0625rem` (`0.375rem 0.9375rem` sm), bold `700` Inter `0.8125rem`.
- **Colors & States:** Fill `#c84b00` with `#ffffff` ink; hover shifts in `120ms` to `#b24000`; active compresses to `scale(0.97)` over `80ms` with `#9a3400` fill (releasing over `150ms` smooth-out); keyboard `:focus-visible` shows an instant `2px` `#14171c` ring (`2px` offset); disabled drops to `opacity: 0.5`.

### Secondary Button (`.btn--secondary`)
Quiet pure-white capsule action for toolbar submit (`Apply`), pagination (`Previous`/`Next`), dialog cancel, and dashboard shortcuts.
- **Shape & Padding:** Full capsule (`9999px`), `min-height: 2.375rem` (`2.125rem` sm), padding `0.4375rem 1.0625rem`.
- **Colors & States:** `#ffffff` fill, `#14171c` ink, `1px solid #d3d9e3` border; hover shifts to `#f3f5f8` fill and `#9ca6b8` border; active scales to `0.97`; keyboard `:focus-visible` ring `2px solid #14171c`; disabled `opacity: 0.5`.

### Row Actions Menu (`.row-actions-trigger`, `.row-actions-menu`)
Compact vertical three-dots (`⋮`) kebab trigger in directory table rows opening a crisp floating action menu so tables stay uncluttered and can grow cleanly as future modules add per-row actions.
- **Trigger Shape & States:** Circular/capsule icon button (`2rem × 2rem` / `32px` on desktop, expanding to `2.375rem × 2.375rem` / `38px` on `@media (pointer: coarse)` touch devices), resting transparent with `#586173` ink (`1px solid #d3d9e3` border and `#14171c` ink in High Contrast). On parent row hover or `:focus-within`, the trigger fills softly with `#f3f5f8` and `#14171c` ink (`#e6eaf0` on direct hover); while open (`.is-open`), it flips to solid obsidian `#14171c` with `#ffffff` ink and carries `.t-press t-press--icon` tactile compression (`scale(0.95)`).
- **Floating Menu & Motion:** Portaled to `document.body` (`position: fixed`, `z-index: 60`, `11.25rem–16rem` width, `14px` radius, `1px solid #dfe4ec`, `--shadow-dropdown`) so horizontal scroll wrappers and row hover lifts never clip it. Auto-flips upward (`data-origin="bottom-right"`) when near the viewport bottom, clamps horizontally on narrow screens, and animates with Transitions.dev `05-menu-dropdown` (`250ms` enter / `150ms` exit, `0.97 <-> 1` scale, instant under reduced motion).
- **Menu Items & Keyboard:** Each `role="menuitem"` (`2.125rem` min-height, `8px` radius, `15px` leading icon) switches highlight **instantly** to `#f3f5f8` / `#14171c` on hover or keyboard focus (`ArrowDown`/`ArrowUp`/`Home`/`End`/`Escape`, skipping disabled items). Destructive actions (`Delete`) sit below a `1px` `<hr>` divider in crimson `#991b1b` (`#fef2f2` hover/focus). Compact `.btn--tonal*` pills remain available for inline secondary actions outside directory tables.

### Status Filter Pills (`.status-tab` / `.status-tab-count`)
Tactile filter group in the unified directory toolbar for instant roster segmentation (`All staff`, `Active`, `Inactive`, or audit outcomes).
- **Shape & Padding:** Capsule (`9999px`), fixed `height: 2.125rem` (`34px`), padding `0 0.875rem`, `0.4375rem` gap between label and tabular count badge.
- **Colors & States:** Inactive pills sit in `#ffffff` with `1px solid rgba(20, 23, 28, 0.08)` hairline and `#3f4756` ink; hover darkens border to `#9ca6b8` and ink to `#14171c`. Active pill flips to solid obsidian `#14171c` with `#ffffff` ink and a translucent `18%` white count pill (`0.71875rem`, `700`, `tabular-nums`), leaving clinic orange free for the primary CTA.

### Detached Floating Row Strip (`.data-table tbody tr`) — Signature Component
Semantic accessible `<table>` rows styled as independent pure-white horizontal trays hovering above the cool-mist canvas.
- **Shape & Padding:** `border-collapse: separate; border-spacing: 0 0.375rem` (`6px` vertical gap); cells carry `0.625rem 1rem` padding (`0.4375rem 0.75rem` compact) and `11px` corner radius on first/last cells, with uppercase `0.6875rem` `700` column headers floating borderlessly above. Staff rows lead with a `32px` circular monogram avatar (`.staff-avatar` in `#fff2e8`/`#b83b0b` for active login, `#f3f5f8`/`#3f4756` standard, muted inactive) beside linked bold name and monospace `.code-pill`.
- **Colors & States:** Pure `#ffffff` background framed by `1px solid rgba(20, 23, 28, 0.08)`. On desktop pointer hover, the row gently lifts `translateY(-1px)` (`120ms` in, `200ms` out), warms to `#fffcfa`, and highlights its perimeter with `rgba(250, 103, 0, 0.36)`; `:focus-within` applies the same warm tint and border without shifting layout. New rows softly fade-lift via `@starting-style` (`opacity: 0; translateY(3px)`), disabled cleanly under reduced motion. Below `600px` container width, each row folds into a vertical white card with uppercase row labels.

### Status Pill Badge (`.status-badge`)
Borderless soft-tint capsule conveying staff, branch, login, MFA, and audit status without cluttering dense rows.
- **Shape & Padding:** Permanent pill (`9999px`), padding `0.21875rem 0.625rem`, `0.75rem` `600` ink, `0.375rem` gap before a `6px` geometric indicator (`::before`).
- **Colors & States:** Five states via `data-state`: `ok` (`#ecfdf5` / `#065f46`, green circle), `warn` (`#fefce8` / `#713f12`, yellow-ochre `45deg` diamond), `error` (`#fef2f2` / `#991b1b`, crimson square), `info` (`#eff6ff` / `#1e40af`, blue circle), and `neutral`/`loading` (`#f1f4f8` / `#475162`, slate circle). High Contrast mode restores `1px` semantic borders.

### Floating-Label Input (`.t-float-field` / `.t-float-input`)
Pure-CSS floating-label text, email, code, and select fields preserved across all authentication screens and CRUD modal dialogs.
- **Shape & Padding:** Rectangular `10px` radius (`--radius-md`), `min-height: 3.125rem` (`50px`; `3.25rem` on auth forms; `2.875rem` compact density), padding `1.25rem 0.875rem 0.375rem` (`2.375rem` left with leading icon).
- **Colors & States:** `#ffffff` fill, `#14171c` ink, `1px solid #d3d9e3` border (`#9ca6b8` hover). On `:focus-within`, `:not(:placeholder-shown)`, or `:autofill`, the label floats smoothly (`translate: 0 -9px; scale: 0.78` over `200ms` smooth-out) and turns `#b83b0b` while focused; the input border switches **instantly** to `#14171c` (`--border-strong`). Invalid inputs switch border to `#dc2626` and label/message to `#b91c1c`, with optional horizontal shake (`.is-shaking`) neutralized under reduced motion.

### Sidebar Navigation & Active Pill (`.sidebar-nav-link`)
Calm vertical workspace navigation inside the pure-white `240px` (`64px` collapsed) left sidebar rail and mobile swipe drawer.
- **Shape & Padding:** Capsule (`9999px`), `min-height: 2.375rem` (`38px`), padding `0.4375rem 0.75rem`, `0.625rem` icon-to-label gap, collapsible `HR & Access` accordion group (`0.75rem` `700` uppercase trigger).
- **Colors & States:** Resting links sit transparent with `#3f4756` ink (`500`) and brighten on hover to `#f3f5f8` / `#14171c`. The active page pill (`.is-active`, `aria-current="page"`) displays `#fff2e8` soft warm-orange fill, `#b83b0b` bold `700` ink, and a trailing `14px` chevron (`#ffe4cf` / `#9a3412` on hover; `#fdba74` border in High Contrast).

### Overlays & Supporting Primitives
- **Branded Select Dropdown (`.select-dropdown`):** Capsule trigger in directory toolbars (`border-color: rgba(20, 23, 28, 0.08)`), floating `14px` menu (`--shadow-dropdown`) animating with origin-aware `0.97 -> 1` scale (`250ms` enter / `150ms` exit), instant option highlight on keyboard navigation, and `#fff2e8`/`#b83b0b` active selection with check icon.
- **Native `<dialog>` Modals & Toasts (`.app-dialog`, `.toast-card`):** `14px` white surfaces over `rgba(15, 18, 24, 0.5)` backdrop (`250ms` enter / `150ms` exit scale `0.96 <-> 1`); top-center toasts (`350ms` enter with `2px` blur clear) handle transient confirmations while persistent `AlertBanner` (`10px` radius) stays visible for errors and follow-up warnings.
- **KPI & Security Cards (`.kpi-card`, `.security-card`):** Flat `#ffffff` cards with `14px` radius, `1px solid rgba(20, 23, 28, 0.08)` hairline, and zero box-shadow.

## Do's and Don'ts

### Do:
- **Do** rest detached `#ffffff` floating row strips (`11px` radius, `6px` vertical `border-spacing`) directly on the `#edf0f4` cool-mist canvas with a single `1px solid rgba(20, 23, 28, 0.08)` perimeter hairline.
- **Do** use `#c84b00` (`--brand-orange-btn`) with bold `#ffffff` text for primary capsule buttons (`>= 4.71:1` WCAG AA) and reserve `#fa6700` (`--brand-orange`) strictly for the brand emblem, toggles, progress meters, and graphic accents.
- **Do** keep status filter tabs active in obsidian `#14171c` with white ink so the single `#c84b00` primary CTA remains visually uncontested in every directory viewport.
- **Do** consolidate directory table row actions into the vertical three-dots `RowActionsMenu` (`.row-actions-trigger` + portaled `.row-actions-menu`) so rows stay clean, actions never wrap awkwardly, and destructive items stay separated behind an `<hr>` divider.
- **Do** pair every semantic status pill with both explicit text and distinct shape geometry (circle for success/info/neutral, rotated diamond for yellow-ochre warning, square for crimson error).
- **Do** apply `tabular-nums` to employee codes, branch codes, counts, phone numbers, timestamps, and pagination labels, and wire every animated transition to `transitions.css` tokens with both OS and `[data-motion='reduced']` guards.
- **Do** preserve the `50/50` login hero photo split layout and rectangular (`10px`) floating-label inputs inside auth screens and CRUD `<dialog>` forms.

### Don't:
- **Don't** wrap directory tables in heavy bordered outer card boxes, draw vertical spreadsheet cell gridlines, or add one-sided decorative orange accent bars to rows.
- **Don't** apply drop shadows to resting floating row strips, KPI cards, security panels, or buttons—reserve shadows strictly for dropdown menus, toasts, and `<dialog>` overlays.
- **Don't** place white text over `#fa6700` buttons or banners, and don't reuse orange for warning or error alerts.
- **Don't** tween focus border color or dropdown option highlight hover states; focus rings (`2px solid #14171c`) and menu highlights must switch instantaneously.
- **Don't** load external font CDNs or persist display or session preferences in `localStorage`/`sessionStorage`; keep Outfit and Inter self-hosted (with their OFL licences) and non-sensitive visual preferences in IndexedDB/memory.
