import type { ReactNode } from 'react';

export type AlertKind = 'error' | 'success' | 'warn' | 'info';

export type AlertBannerProps = {
  kind: AlertKind;
  children: ReactNode;
  onDismiss?: () => void;
  className?: string;
};

function AlertIcon({ kind }: { kind: AlertKind }) {
  if (kind === 'error') {
    return (
      <svg
        className="alert-icon"
        width="18"
        height="18"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="10" cy="10" r="8" />
        <path d="M12.75 7.25 7.25 12.75M7.25 7.25l5.5 5.5" />
      </svg>
    );
  }
  if (kind === 'success') {
    return (
      <svg
        className="alert-icon"
        width="18"
        height="18"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="10" cy="10" r="8" />
        <path d="M6.75 10.25 9 12.5l4.5-4.75" />
      </svg>
    );
  }
  if (kind === 'warn') {
    return (
      <svg
        className="alert-icon"
        width="18"
        height="18"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M10 3 2.5 16.5h15L10 3Z" />
        <path d="M10 8v3.75M10 14.25h.01" />
      </svg>
    );
  }
  return (
    <svg
      className="alert-icon"
      width="18"
      height="18"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="10" cy="10" r="8" />
      <path d="M10 9.25v4.5M10 6.5h.01" />
    </svg>
  );
}

/**
 * Accessible alert banner that pairs colour with a distinct icon so meaning
 * never relies on colour alone. Uses Transitions.dev `.t-toast.is-open` reveal.
 */
export function AlertBanner({ kind, children, onDismiss, className }: AlertBannerProps) {
  const isError = kind === 'error';
  return (
    <div
      className={`alert alert--${kind} t-toast is-open${className ? ` ${className}` : ''}`}
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
    >
      <AlertIcon kind={kind} />
      <div className="alert-body">{children}</div>
      {onDismiss ? (
        <button
          type="button"
          className="alert-dismiss t-press t-press--icon t-focus-ring"
          aria-label="Dismiss message"
          onClick={onDismiss}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      ) : null}
    </div>
  );
}
