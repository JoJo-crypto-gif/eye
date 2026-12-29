/**
 * Parses a CSS custom property duration into milliseconds, handling both `150ms`
 * and minified second values such as `.15s` (per Transitions.dev `_adapters.md`).
 */
export function cssDurationToMs(raw: string, fallbackMs: number): number {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return fallbackMs;
  if (trimmed.endsWith('ms')) {
    const parsed = Number.parseFloat(trimmed);
    return Number.isFinite(parsed) ? parsed : fallbackMs;
  }
  if (trimmed.endsWith('s')) {
    const parsed = Number.parseFloat(trimmed);
    return Number.isFinite(parsed) ? parsed * 1000 : fallbackMs;
  }
  const parsed = Number.parseFloat(trimmed);
  return Number.isFinite(parsed) ? parsed : fallbackMs;
}

export function readMotionTokenMs(varName: string, fallbackMs: number): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return fallbackMs;
  }
  const raw = window.getComputedStyle(document.documentElement).getPropertyValue(varName);
  return cssDurationToMs(raw, fallbackMs);
}

/**
 * Returns true if reduced motion is effectively active (either via explicit
 * `data-motion="reduced"` override or OS `prefers-reduced-motion: reduce` when not `"full"`).
 */
export function isReducedMotionActive(): boolean {
  if (typeof document === 'undefined') return false;
  const attr = document.documentElement.getAttribute('data-motion');
  if (attr === 'reduced') return true;
  if (attr === 'full') return false;
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}
