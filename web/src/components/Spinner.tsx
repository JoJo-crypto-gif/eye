export type SpinnerProps = {
  size?: number;
  label?: string;
  decorative?: boolean;
};

/**
 * Transitions.dev `.t-spinner` (46-spinner.md).
 * Keeps rotation under reduced motion because it is the status indicator itself.
 */
export function Spinner({ size = 18, label = 'Loading', decorative = false }: SpinnerProps) {
  return (
    <span
      className="t-spinner"
      data-state="visible"
      role={decorative ? undefined : 'status'}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative ? 'true' : undefined}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
      >
        <circle className="t-spinner-track" cx="12" cy="12" r="9" strokeWidth="2.5" />
        <circle
          className="t-spinner-arc"
          cx="12"
          cy="12"
          r="9"
          pathLength={100}
          strokeWidth="2.5"
          strokeLinecap="round"
          transform="rotate(-90 12 12)"
        />
      </svg>
    </span>
  );
}
