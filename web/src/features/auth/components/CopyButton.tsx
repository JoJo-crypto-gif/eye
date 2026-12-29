import { useEffect, useRef, useState } from 'react';

type CopyState = 'idle' | 'copied' | 'failed';

let lastAnnouncedCopyMessage = '';

export type CopyButtonProps = {
  value: string;
  label: string;
  ariaLabel?: string;
};

/**
 * Accessible copy-to-clipboard button pairing the Transitions.dev `.t-copy` icon cross-blur
 * with an external `role="status"` live region (with VoiceOver duplicate-message handling).
 */
export function CopyButton({ value, label, ariaLabel }: CopyButtonProps) {
  const [state, setState] = useState<CopyState>('idle');
  const [statusMessage, setStatusMessage] = useState('');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  async function handleCopy() {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }

    let ok = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(value);
        ok = true;
      }
    } catch {
      ok = false;
    }

    let nextMessage = ok ? 'Copied' : 'Copy failed';
    if (nextMessage === lastAnnouncedCopyMessage) {
      nextMessage += '\u00A0';
    }
    lastAnnouncedCopyMessage = nextMessage;

    setState(ok ? 'copied' : 'failed');
    setStatusMessage('');
    window.requestAnimationFrame(() => setStatusMessage(nextMessage));

    timerRef.current = window.setTimeout(() => {
      setState('idle');
      setStatusMessage('');
      timerRef.current = null;
    }, 1500);
  }

  return (
    <span className="t-copy" data-state={state}>
      <button
        type="button"
        className="t-copy-btn t-press t-focus-ring"
        aria-label={ariaLabel}
        onClick={handleCopy}
      >
        <span className="t-copy-icon-slot" aria-hidden="true">
          <svg
            className="t-copy-icon"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
            <path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2" />
          </svg>
          <svg
            className="t-copy-check"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M3.25 8.5 6.5 11.75 12.75 4.5" />
          </svg>
        </span>
        <span>{label}</span>
      </button>
      <span className="t-copy-status" role="status" aria-live="polite">
        {statusMessage}
      </span>
    </span>
  );
}
