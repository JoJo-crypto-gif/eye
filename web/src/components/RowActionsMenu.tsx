import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { isReducedMotionActive, readMotionTokenMs } from '../styles/motion-utils.js';

export type RowActionIcon = 'eye' | 'edit' | 'shield' | 'trash' | 'file';

export type RowActionItem = {
  id: string;
  label: string;
  icon?: RowActionIcon;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  separatorBefore?: boolean;
};

export type RowActionsMenuProps = {
  /** Accessible label for the three-dots trigger, e.g. "Actions for Ama Boateng". */
  ariaLabel: string;
  items: readonly RowActionItem[];
  /** Optional initial open state (useful for render previews and tests). */
  initialOpen?: boolean;
};

export type RowMenuOrigin = 'top-right' | 'bottom-right';

export type RowMenuPosition = {
  top: number;
  left: number;
  origin: RowMenuOrigin;
};

const openMenuListeners = new Set<(openedId: string) => void>();

function notifyMenuOpened(openedId: string): void {
  for (const listener of openMenuListeners) {
    listener(openedId);
  }
}

export function findMenuActionIndex(
  items: readonly Pick<RowActionItem, 'disabled'>[],
  startIndex: number,
  direction: 1 | -1,
): number {
  const count = items.length;
  if (count === 0) return -1;
  for (let step = 1; step <= count; step += 1) {
    const candidate = (startIndex + direction * step + count) % count;
    if (!items[candidate]?.disabled) {
      return candidate;
    }
  }
  return -1;
}

export function findEdgeMenuActionIndex(
  items: readonly Pick<RowActionItem, 'disabled'>[],
  edge: 'first' | 'last',
): number {
  if (edge === 'first') {
    return items.findIndex((item) => !item.disabled);
  }
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (!items[i]?.disabled) return i;
  }
  return -1;
}

export function computeRowMenuPosition(
  triggerRect: { top: number; bottom: number; left: number; right: number },
  viewport: { width: number; height: number },
  menuSize: { width: number; height: number },
  gap = 6,
  margin = 10,
): RowMenuPosition {
  const spaceBelow = viewport.height - triggerRect.bottom - gap - margin;
  const spaceAbove = triggerRect.top - gap - margin;
  const flipUp = spaceBelow < menuSize.height && spaceAbove > spaceBelow;

  const rawTop = flipUp
    ? triggerRect.top - gap - menuSize.height
    : triggerRect.bottom + gap;
  const maxTop = Math.max(margin, viewport.height - menuSize.height - margin);
  const top = Math.min(Math.max(margin, rawTop), maxTop);

  const rawLeft = triggerRect.right - menuSize.width;
  const maxLeft = Math.max(margin, viewport.width - menuSize.width - margin);
  const left = Math.min(Math.max(margin, rawLeft), maxLeft);

  return {
    top: Math.round(top),
    left: Math.round(left),
    origin: flipUp ? 'bottom-right' : 'top-right',
  };
}

function ActionIcon({ kind }: { kind: RowActionIcon }) {
  if (kind === 'eye') {
    return (
      <svg
        width="15"
        height="15"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M2.25 10s2.85-5 7.75-5 7.75 5 7.75 5-2.85 5-7.75 5-7.75-5-7.75-5Z" />
        <circle cx="10" cy="10" r="2.25" />
      </svg>
    );
  }
  if (kind === 'edit') {
    return (
      <svg
        width="15"
        height="15"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M13.75 3.75a2.12 2.12 0 0 1 3 3L7.5 16l-4 1 1-4 9.25-9.25Z" />
      </svg>
    );
  }
  if (kind === 'shield') {
    return (
      <svg
        width="15"
        height="15"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M10 2.5 4 5v4.5c0 4 2.55 6.85 6 8 3.45-1.15 6-4 6-8V5l-6-2.5Z" />
        <path d="m7.5 10 1.75 1.75L12.75 8" />
      </svg>
    );
  }
  if (kind === 'trash') {
    return (
      <svg
        width="15"
        height="15"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M3.5 5.5h13M7.5 5.5V4a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.5" />
        <path d="M5.5 5.5 6.25 16a1.5 1.5 0 0 0 1.5 1.4h4.5a1.5 1.5 0 0 0 1.5-1.4l.75-10.5" />
      </svg>
    );
  }
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5.5 3.25h6.25L15.5 7v9.75a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V4.25a1 1 0 0 1 1-1Z" />
      <path d="M11.5 3.5V7h3.75M7.5 10.5h5M7.5 13.5h3.5" />
    </svg>
  );
}

/**
 * Compact vertical three-dots (`⋮`) table row action menu powered by
 * Transitions.dev `05-menu-dropdown` (`.t-dropdown`, `.is-open`, `.is-closing`,
 * `data-origin="top-right" | "bottom-right"`). Portals to `document.body` while
 * active so table scroll containers and row transforms never clip the menu.
 */
export function RowActionsMenu({
  ariaLabel,
  items,
  initialOpen = false,
}: RowActionsMenuProps) {
  const instanceId = useId();
  const triggerId = `${instanceId}-trigger`;
  const menuId = `${instanceId}-menu`;

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const closeTimerRef = useRef<number | null>(null);
  const openRafRef = useRef<number | null>(null);
  const pendingFocusIndexRef = useRef<number | null>(null);
  const pointerDownRef = useRef(false);

  const [mounted, setMounted] = useState(initialOpen);
  const [open, setOpen] = useState(initialOpen);
  const [closing, setClosing] = useState(false);
  const [position, setPosition] = useState<RowMenuPosition>({
    top: 0,
    left: 0,
    origin: 'top-right',
  });

  const clearTimers = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (openRafRef.current !== null) {
      window.cancelAnimationFrame(openRafRef.current);
      openRafRef.current = null;
    }
  }, []);

  const updatePosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    if (!triggerEl || typeof window === 'undefined') return;
    const rect = triggerEl.getBoundingClientRect();
    const menuEl = menuRef.current;
    const measuredWidth = menuEl?.offsetWidth || 184;
    const measuredHeight =
      menuEl?.offsetHeight || Math.max(48, items.length * 38 + 14);
    setPosition(
      computeRowMenuPosition(
        rect,
        { width: window.innerWidth, height: window.innerHeight },
        { width: measuredWidth, height: measuredHeight },
      ),
    );
  }, [items.length]);

  const closeMenu = useCallback(
    (restoreFocus = false) => {
      pendingFocusIndexRef.current = null;
      if (!mounted && !open) return;
      clearTimers();
      setOpen(false);
      if (restoreFocus) {
        triggerRef.current?.focus();
      }
      if (isReducedMotionActive()) {
        setClosing(false);
        setMounted(false);
        return;
      }
      setClosing(true);
      const closeMs = readMotionTokenMs('--dropdown-close-dur', 150);
      closeTimerRef.current = window.setTimeout(() => {
        setClosing(false);
        setMounted(false);
        closeTimerRef.current = null;
      }, closeMs);
    },
    [clearTimers, mounted, open],
  );

  const openMenu = useCallback(
    (focusIndex: number | null = null) => {
      clearTimers();
      notifyMenuOpened(instanceId);
      pendingFocusIndexRef.current = focusIndex;
      setClosing(false);
      setMounted(true);

      if (isReducedMotionActive()) {
        setOpen(true);
        return;
      }

      // Mount at pre-open scale first, then flip `.is-open` on next animation frame
      setOpen(false);
      openRafRef.current = window.requestAnimationFrame(() => {
        openRafRef.current = null;
        setOpen(true);
      });
    },
    [clearTimers, instanceId],
  );

  // Close automatically when another row's action menu opens
  useEffect(() => {
    const onOtherOpened = (otherId: string) => {
      if (otherId !== instanceId) {
        closeMenu(false);
      }
    };
    openMenuListeners.add(onOtherOpened);
    return () => {
      openMenuListeners.delete(onOtherOpened);
    };
  }, [instanceId, closeMenu]);

  useEffect(() => clearTimers, [clearTimers]);

  // Measure and position immediately before paint when mounted
  useLayoutEffect(() => {
    if (!mounted) return;
    updatePosition();
  }, [mounted, updatePosition]);

  // Move focus into the menu when opened via keyboard
  useEffect(() => {
    if (!open || pendingFocusIndexRef.current === null) return;
    const targetIndex = pendingFocusIndexRef.current;
    pendingFocusIndexRef.current = null;
    itemRefs.current[targetIndex]?.focus({ preventScroll: true });
  }, [open]);

  // Dismiss on outside click, Escape, scroll, or reposition on resize
  useEffect(() => {
    if (!mounted) return;

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      closeMenu(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMenu(true);
      }
    };

    const handleScroll = (event: Event) => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) {
        return;
      }
      closeMenu(false);
    };

    const handleResize = () => updatePosition();

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResize);
    };
  }, [mounted, closeMenu, updatePosition]);

  if (items.length === 0) {
    return null;
  }

  function handleTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const firstEnabled = findEdgeMenuActionIndex(items, 'first');
      if (open) {
        if (firstEnabled >= 0) itemRefs.current[firstEnabled]?.focus({ preventScroll: true });
      } else {
        openMenu(firstEnabled >= 0 ? firstEnabled : null);
      }
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      const lastEnabled = findEdgeMenuActionIndex(items, 'last');
      if (open) {
        if (lastEnabled >= 0) itemRefs.current[lastEnabled]?.focus({ preventScroll: true });
      } else {
        openMenu(lastEnabled >= 0 ? lastEnabled : null);
      }
      return;
    }

    if (event.key === 'Escape' && open) {
      event.preventDefault();
      closeMenu(false);
    }
  }

  function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Tab') {
      closeMenu(false);
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }

    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      return;
    }

    event.preventDefault();
    const activeEl = document.activeElement;
    const currentIndex = itemRefs.current.findIndex((el) => el === activeEl);
    let nextIndex = -1;

    if (event.key === 'Home') {
      nextIndex = findEdgeMenuActionIndex(items, 'first');
    } else if (event.key === 'End') {
      nextIndex = findEdgeMenuActionIndex(items, 'last');
    } else if (event.key === 'ArrowDown') {
      nextIndex = findMenuActionIndex(items, currentIndex, 1);
    } else if (event.key === 'ArrowUp') {
      nextIndex = findMenuActionIndex(
        items,
        currentIndex < 0 ? 0 : currentIndex,
        -1,
      );
    }

    if (nextIndex >= 0) {
      itemRefs.current[nextIndex]?.focus({ preventScroll: true });
    }
  }

  const menuNode = (
    <div
      ref={menuRef}
      id={menuId}
      role="menu"
      aria-labelledby={triggerId}
      aria-hidden={!open || undefined}
      data-origin={position.origin}
      className={`row-actions-menu t-dropdown${open ? ' is-open' : ''}${closing ? ' is-closing' : ''}`}
      style={
        mounted
          ? {
              position: 'fixed',
              top: `${position.top}px`,
              left: `${position.left}px`,
            }
          : undefined
      }
      onKeyDown={handleMenuKeyDown}
    >
      {items.map((item, index) => (
        <Fragment key={item.id}>
          {item.separatorBefore && index > 0 ? (
            <hr className="row-actions-sep" aria-hidden="true" />
          ) : null}
          <button
            ref={(node) => {
              itemRefs.current[index] = node;
            }}
            type="button"
            role="menuitem"
            tabIndex={open && !item.disabled ? 0 : -1}
            disabled={item.disabled}
            title={item.disabled ? item.disabledReason : undefined}
            className={`row-actions-item t-focus-ring${item.danger ? ' row-actions-item--danger' : ''}`}
            onClick={() => {
              if (item.disabled) return;
              closeMenu(false);
              item.onSelect();
            }}
          >
            {item.icon ? (
              <span className="row-actions-item-icon" aria-hidden="true">
                <ActionIcon kind={item.icon} />
              </span>
            ) : null}
            <span className="row-actions-item-label">{item.label}</span>
          </button>
        </Fragment>
      ))}
    </div>
  );

  const canPortal = typeof document !== 'undefined' && Boolean(document.body);

  return (
    <div className="row-actions-wrap">
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        className={`row-actions-trigger t-press t-press--icon t-focus-ring${open ? ' is-open' : ''}`}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onPointerDown={() => {
          pointerDownRef.current = true;
        }}
        onClick={() => {
          const fromPointer = pointerDownRef.current;
          pointerDownRef.current = false;
          if (open) {
            closeMenu(false);
          } else {
            const firstEnabled = findEdgeMenuActionIndex(items, 'first');
            openMenu(fromPointer || firstEnabled < 0 ? null : firstEnabled);
          }
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 20 20"
          fill="currentColor"
          aria-hidden="true"
        >
          <circle cx="10" cy="4.75" r="1.5" />
          <circle cx="10" cy="10" r="1.5" />
          <circle cx="10" cy="15.25" r="1.5" />
        </svg>
      </button>

      {mounted && canPortal ? createPortal(menuNode, document.body) : !canPortal ? menuNode : null}
    </div>
  );
}
