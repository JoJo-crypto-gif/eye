import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { isReducedMotionActive, readMotionTokenMs } from '../styles/motion-utils.js';

export type ToastKind = 'success' | 'info' | 'warn' | 'error';

export type ToastPhase = 'entering' | 'open' | 'closing';

export type ToastOptions = {
  kind?: ToastKind;
  message: string;
  /** Override auto-dismiss duration in ms. Pass `0` to keep open until manually dismissed. */
  durationMs?: number;
};

export type ToastRecord = {
  id: string;
  kind: ToastKind;
  message: string;
  durationMs: number;
  phase: ToastPhase;
};

export type ToastApi = {
  show: (options: ToastOptions) => string;
  success: (message: string, durationMs?: number) => string;
  info: (message: string, durationMs?: number) => string;
  warn: (message: string, durationMs?: number) => string;
  error: (message: string, durationMs?: number) => string;
  dismiss: (id: string) => void;
  clearAll: () => void;
};

export const MAX_VISIBLE_TOASTS = 4;

export const DEFAULT_TOAST_DURATIONS: Record<ToastKind, number> = {
  success: 4500,
  info: 4500,
  warn: 7000,
  error: 7000,
};

let toastSeq = 0;

function nextToastId(): string {
  toastSeq += 1;
  return `toast-${toastSeq}`;
}

export function resolveToastDurationMs(kind: ToastKind, customMs?: number): number {
  if (typeof customMs === 'number' && Number.isFinite(customMs) && customMs >= 0) {
    return customMs;
  }
  return DEFAULT_TOAST_DURATIONS[kind];
}

export function createToastRecord(
  options: ToastOptions,
  overrides?: { id?: string; phase?: ToastPhase },
): ToastRecord {
  const kind: ToastKind = options.kind ?? 'info';
  return {
    id: overrides?.id ?? nextToastId(),
    kind,
    message: options.message,
    durationMs: resolveToastDurationMs(kind, options.durationMs),
    phase: overrides?.phase ?? 'entering',
  };
}

/**
 * Prepends a new toast (newest on top) and marks the oldest active toast(s)
 * beyond `maxVisible` as `closing` so they exit smoothly via `.t-toast`.
 */
export function enqueueToast(
  current: readonly ToastRecord[],
  next: ToastRecord,
  maxVisible = MAX_VISIBLE_TOASTS,
): { items: ToastRecord[]; evictedIds: string[] } {
  const combined = [next, ...current];
  let activeCount = 0;
  const evictedIds: string[] = [];

  const items = combined.map((item) => {
    if (item.phase === 'closing') {
      return item;
    }
    activeCount += 1;
    if (activeCount > maxVisible) {
      evictedIds.push(item.id);
      return { ...item, phase: 'closing' as const };
    }
    return item;
  });

  return { items, evictedIds };
}

/**
 * Schedules removal timers for every toast in `closing` (or removes them immediately
 * when reduced motion is active) and cancels any orphaned timers for removed toasts.
 * Driven purely from React effects so no side effects happen inside `setState` updaters.
 */
export function syncClosingToasts<TTimer = number>(params: {
  toasts: readonly ToastRecord[];
  timers: Map<string, TTimer>;
  reducedMotion: boolean;
  closeMs: number;
  scheduleTimeout: (fn: () => void, ms: number) => TTimer;
  cancelTimeout: (timer: TTimer) => void;
  removeIds: (ids: ReadonlySet<string>) => void;
}): void {
  const presentIds = new Set(params.toasts.map((item) => item.id));
  for (const [id, timer] of params.timers.entries()) {
    if (!presentIds.has(id)) {
      params.cancelTimeout(timer);
      params.timers.delete(id);
    }
  }

  const closingIds = params.toasts
    .filter((item) => item.phase === 'closing')
    .map((item) => item.id);
  if (closingIds.length === 0) {
    return;
  }

  if (params.reducedMotion) {
    for (const id of closingIds) {
      const existing = params.timers.get(id);
      if (existing !== undefined) {
        params.cancelTimeout(existing);
        params.timers.delete(id);
      }
    }
    params.removeIds(new Set(closingIds));
    return;
  }

  for (const id of closingIds) {
    if (params.timers.has(id)) {
      continue;
    }
    const timer = params.scheduleTimeout(() => {
      params.timers.delete(id);
      params.removeIds(new Set([id]));
    }, params.closeMs);
    params.timers.set(id, timer);
  }
}

const NOOP_TOAST_API: ToastApi = {
  show: () => '',
  success: () => '',
  info: () => '',
  warn: () => '',
  error: () => '',
  dismiss: () => {},
  clearAll: () => {},
};

const ToastContext = createContext<ToastApi>(NOOP_TOAST_API);

export function useToast(): ToastApi {
  return useContext(ToastContext);
}

function ToastIcon({ kind }: { kind: ToastKind }) {
  if (kind === 'success') {
    return (
      <svg
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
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
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M10 3 2.5 16.5h15L10 3Z" />
        <path d="M10 8v3.75M10 14.25h.01" />
      </svg>
    );
  }
  if (kind === 'error') {
    return (
      <svg
        width="16"
        height="16"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="10" cy="10" r="8" />
        <path d="M12.75 7.25 7.25 12.75M7.25 7.25l5.5 5.5" />
      </svg>
    );
  }
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="10" cy="10" r="8" />
      <path d="M10 9.25v4.5M10 6.5h.01" />
    </svg>
  );
}

type ToastItemProps = {
  toast: ToastRecord;
  onEntered: (id: string) => void;
  onDismiss: (id: string) => void;
};

function ToastItem({ toast, onEntered, onDismiss }: ToastItemProps) {
  const itemRef = useRef<HTMLDivElement | null>(null);
  const [paused, setPaused] = useState(false);
  const remainingRef = useRef(toast.durationMs);
  const startedAtRef = useRef<number | null>(null);

  // Trigger Transitions.dev `.t-toast` -> `.t-toast.is-open` open animation after first paint.
  useEffect(() => {
    if (toast.phase !== 'entering') return;
    const el = itemRef.current;
    if (el) {
      void el.offsetWidth;
    }
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        onEntered(toast.id);
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) {
        window.cancelAnimationFrame(raf2);
      }
    };
  }, [toast.id, toast.phase, onEntered]);

  // Auto-dismiss timer that pauses cleanly while hovered or keyboard-focused.
  useEffect(() => {
    if (toast.phase !== 'open' || toast.durationMs <= 0 || paused) {
      return;
    }
    const waitMs = Math.max(remainingRef.current, 0);
    startedAtRef.current = Date.now();
    const timer = window.setTimeout(() => {
      onDismiss(toast.id);
    }, waitMs);

    return () => {
      window.clearTimeout(timer);
      if (startedAtRef.current !== null) {
        const elapsed = Date.now() - startedAtRef.current;
        remainingRef.current = Math.max(1200, remainingRef.current - elapsed);
        startedAtRef.current = null;
      }
    };
  }, [toast.id, toast.phase, toast.durationMs, paused, onDismiss]);

  const isOpen = toast.phase === 'open';

  return (
    <div
      ref={itemRef}
      className={`toast-card toast-card--${toast.kind} t-toast${isOpen ? ' is-open' : ''}`}
      data-open={isOpen ? 'true' : 'false'}
      data-toast-kind={toast.kind}
      aria-atomic="true"
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setPaused(false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          onDismiss(toast.id);
        }
      }}
    >
      <span className={`toast-icon-badge toast-icon-badge--${toast.kind}`} aria-hidden="true">
        <ToastIcon kind={toast.kind} />
      </span>
      <div className="toast-message">{toast.message}</div>
      <button
        type="button"
        className="toast-dismiss t-press t-press--icon t-focus-ring"
        aria-label="Dismiss notification"
        onClick={() => onDismiss(toast.id)}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      </button>
    </div>
  );
}

export type ToastViewportProps = {
  toasts: readonly ToastRecord[];
  onEntered: (id: string) => void;
  onDismiss: (id: string) => void;
};

export function ToastViewport({ toasts, onEntered, onDismiss }: ToastViewportProps) {
  const assertiveToasts = toasts.filter((item) => item.kind === 'error');
  const politeToasts = toasts.filter((item) => item.kind !== 'error');

  return (
    <section className="toast-viewport" aria-label="Notifications">
      <div className="toast-region" role="alert" aria-live="assertive" aria-atomic="false">
        {assertiveToasts.map((toast) => (
          <ToastItem
            key={toast.id}
            toast={toast}
            onEntered={onEntered}
            onDismiss={onDismiss}
          />
        ))}
      </div>
      <div className="toast-region" role="status" aria-live="polite" aria-atomic="false">
        {politeToasts.map((toast) => (
          <ToastItem
            key={toast.id}
            toast={toast}
            onEntered={onEntered}
            onDismiss={onDismiss}
          />
        ))}
      </div>
    </section>
  );
}

export type ToastProviderProps = {
  children?: ReactNode;
  /** Optional initial toasts (used by render tests). */
  initialToasts?: readonly ToastRecord[];
};

/**
 * Global top-center notification toast provider using Transitions.dev
 * `22-toast` (`.t-toast` / `.is-open`, asymmetric 350ms open / 250ms close)
 * and respecting both OS and `/settings` reduced-motion preferences.
 */
export function ToastProvider({ children, initialToasts }: ToastProviderProps) {
  const [toasts, setToasts] = useState<ToastRecord[]>(() =>
    initialToasts ? [...initialToasts] : [],
  );
  const closeTimersRef = useRef<Map<string, number>>(new Map());

  // Schedule removal for every toast in `closing` (from eviction or manual/auto dismiss).
  useEffect(() => {
    syncClosingToasts({
      toasts,
      timers: closeTimersRef.current,
      reducedMotion: isReducedMotionActive(),
      closeMs: readMotionTokenMs('--toast-close', 250) + 30,
      scheduleTimeout: (fn, ms) => window.setTimeout(fn, ms),
      cancelTimeout: (timer) => window.clearTimeout(timer),
      removeIds: (ids) => {
        setToasts((prev) => prev.filter((item) => !ids.has(item.id)));
      },
    });
  }, [toasts]);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) =>
      prev.map((item) => (item.id === id ? { ...item, phase: 'closing' } : item)),
    );
  }, []);

  const handleEntered = useCallback((id: string) => {
    setToasts((prev) =>
      prev.map((item) =>
        item.id === id && item.phase === 'entering' ? { ...item, phase: 'open' } : item,
      ),
    );
  }, []);

  const show = useCallback((options: ToastOptions): string => {
    const reduced = isReducedMotionActive();
    const record = createToastRecord(options, {
      phase: reduced ? 'open' : 'entering',
    });

    setToasts((prev) => enqueueToast(prev, record, MAX_VISIBLE_TOASTS).items);
    return record.id;
  }, []);

  const clearAll = useCallback(() => {
    for (const timer of closeTimersRef.current.values()) {
      window.clearTimeout(timer);
    }
    closeTimersRef.current.clear();
    setToasts([]);
  }, []);

  useEffect(() => {
    const timers = closeTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const api = useMemo<ToastApi>(
    () => ({
      show,
      success: (message, durationMs) => show({ kind: 'success', message, durationMs }),
      info: (message, durationMs) => show({ kind: 'info', message, durationMs }),
      warn: (message, durationMs) => show({ kind: 'warn', message, durationMs }),
      error: (message, durationMs) => show({ kind: 'error', message, durationMs }),
      dismiss,
      clearAll,
    }),
    [show, dismiss, clearAll],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <ToastViewport toasts={toasts} onEntered={handleEntered} onDismiss={dismiss} />
    </ToastContext.Provider>
  );
}
