import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { isReducedMotionActive, readMotionTokenMs } from '../styles/motion-utils.js';

export type SelectOption = {
  value: string;
  label: string;
  disabled?: boolean;
};

export type DropdownOrigin =
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right';

export type SelectDropdownProps = {
  id?: string;
  name: string;
  value: string;
  options: readonly SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;
  disabled?: boolean;
  required?: boolean;
  autoFocus?: boolean;
  size?: 'sm' | 'md';
  floating?: boolean;
  error?: boolean;
  origin?: DropdownOrigin;
  className?: string;
};

export function findNextEnabledIndex(
  options: readonly SelectOption[],
  startIndex: number,
  direction: 1 | -1,
): number {
  const count = options.length;
  if (count === 0) return -1;
  for (let step = 1; step <= count; step += 1) {
    const candidate = (startIndex + direction * step + count) % count;
    if (!options[candidate]?.disabled) {
      return candidate;
    }
  }
  return -1;
}

export function findEdgeEnabledIndex(
  options: readonly SelectOption[],
  edge: 'first' | 'last',
): number {
  if (edge === 'first') {
    return options.findIndex((opt) => !opt.disabled);
  }
  for (let i = options.length - 1; i >= 0; i -= 1) {
    if (!options[i]?.disabled) return i;
  }
  return -1;
}

export function findTypeaheadIndex(
  options: readonly SelectOption[],
  query: string,
  startIndex: number,
): number {
  const normalized = query.trim().toLowerCase();
  if (!normalized || options.length === 0) return -1;
  const count = options.length;
  for (let offset = 1; offset <= count; offset += 1) {
    const index = (startIndex + offset + count) % count;
    const option = options[index];
    if (option && !option.disabled && option.label.toLowerCase().startsWith(normalized)) {
      return index;
    }
  }
  return -1;
}

export function resolveDropdownOrigin(
  preferred: DropdownOrigin,
  triggerRect: { top: number; bottom: number },
  viewportHeight: number,
  estimatedMenuHeight: number,
): DropdownOrigin {
  const spaceBelow = viewportHeight - triggerRect.bottom - 12;
  const spaceAbove = triggerRect.top - 12;
  if (preferred.startsWith('top-') && spaceBelow < estimatedMenuHeight && spaceAbove > spaceBelow) {
    return preferred.replace('top-', 'bottom-') as DropdownOrigin;
  }
  if (
    preferred.startsWith('bottom-') &&
    spaceAbove < estimatedMenuHeight &&
    spaceBelow > spaceAbove
  ) {
    return preferred.replace('bottom-', 'top-') as DropdownOrigin;
  }
  return preferred;
}

/**
 * Branded, accessible select dropdown using Transitions.dev `05-menu-dropdown`
 * (`.t-dropdown`, `.is-open`, `.is-closing`, and origin-aware `data-origin`).
 */
export function SelectDropdown({
  id: providedId,
  name,
  value,
  options,
  onChange,
  placeholder = 'Select an option',
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
  disabled = false,
  required = false,
  autoFocus = false,
  size = 'md',
  floating = false,
  error = false,
  origin = 'top-left',
  className,
}: SelectDropdownProps) {
  const generatedId = useId();
  const id = providedId ?? generatedId;
  const listboxId = `${id}-listbox`;

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const openRef = useRef(false);
  const suppressNextClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const typeaheadRef = useRef<{ buffer: string; timer: number | null }>({
    buffer: '',
    timer: null,
  });

  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [resolvedOrigin, setResolvedOrigin] = useState<DropdownOrigin>(origin);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  const selectedIndex = useMemo(
    () => options.findIndex((opt) => opt.value === value),
    [options, value],
  );
  const [activeIndex, setActiveIndex] = useState<number>(() =>
    selectedIndex >= 0 ? selectedIndex : findEdgeEnabledIndex(options, 'first'),
  );

  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;
  const displayLabel = selectedOption?.label ?? placeholder;
  const isPlaceholder = selectedOption === undefined;
  const isDisabled = disabled || options.length === 0;

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const closeMenu = useCallback(() => {
    if (!openRef.current) return;
    openRef.current = false;
    setOpen(false);
    clearCloseTimer();
    if (!isReducedMotionActive()) {
      setClosing(true);
      const closeMs = readMotionTokenMs('--dropdown-close-dur', 150);
      closeTimerRef.current = window.setTimeout(() => {
        setClosing(false);
        closeTimerRef.current = null;
      }, closeMs);
    } else {
      setClosing(false);
    }
  }, [clearCloseTimer]);

  const openMenu = useCallback(
    (initialActive?: number) => {
      if (isDisabled) return;
      clearCloseTimer();
      setClosing(false);

      const triggerEl = triggerRef.current;
      if (triggerEl && typeof window !== 'undefined') {
        const rect = triggerEl.getBoundingClientRect();
        const estimatedHeight = Math.min(options.length * 38 + 16, 260);
        setResolvedOrigin(resolveDropdownOrigin(origin, rect, window.innerHeight, estimatedHeight));
      } else {
        setResolvedOrigin(origin);
      }

      const fallbackIndex =
        selectedIndex >= 0 && !options[selectedIndex]?.disabled
          ? selectedIndex
          : findEdgeEnabledIndex(options, 'first');
      setActiveIndex(initialActive !== undefined && initialActive >= 0 ? initialActive : fallbackIndex);
      openRef.current = true;
      setOpen(true);
    },
    [clearCloseTimer, isDisabled, options, origin, selectedIndex],
  );

  const commitOption = useCallback(
    (option: SelectOption) => {
      if (option.disabled) return;
      if (option.value !== value) {
        onChange(option.value);
      }
      closeMenu();
      triggerRef.current?.focus();
    },
    [closeMenu, onChange, value],
  );

  useEffect(() => {
    return () => {
      clearCloseTimer();
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
      }
      if (typeaheadRef.current.timer !== null) {
        window.clearTimeout(typeaheadRef.current.timer);
      }
    };
  }, [clearCloseTimer]);

  // Dismiss on outside click when open
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) {
        closeMenu();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [open, closeMenu]);

  // Keep active option visible inside scrollable long lists
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const el = menuRef.current?.querySelector<HTMLElement>(`#${CSS.escape(`${id}-opt-${activeIndex}`)}`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex, id]);

  function handleKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (isDisabled) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) {
        openMenu(
          selectedIndex >= 0 ? selectedIndex : findEdgeEnabledIndex(options, 'first'),
        );
      } else {
        setActiveIndex((prev) => findNextEnabledIndex(options, prev, 1));
      }
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        openMenu(
          selectedIndex >= 0 ? selectedIndex : findEdgeEnabledIndex(options, 'last'),
        );
      } else {
        setActiveIndex((prev) => findNextEnabledIndex(options, prev, -1));
      }
      return;
    }

    if (event.key === 'Home') {
      if (!open) return;
      event.preventDefault();
      setActiveIndex(findEdgeEnabledIndex(options, 'first'));
      return;
    }

    if (event.key === 'End') {
      if (!open) return;
      event.preventDefault();
      setActiveIndex(findEdgeEnabledIndex(options, 'last'));
      return;
    }

    if (event.key === 'Escape') {
      if (open) {
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
      }
      return;
    }

    if (event.key === 'Tab') {
      if (open) {
        closeMenu();
      }
      return;
    }

    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      // Guard against synthetic button click dispatched after keyboard Enter/Space activation
      suppressNextClickRef.current = true;
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
      }
      suppressClickTimerRef.current = window.setTimeout(() => {
        suppressNextClickRef.current = false;
        suppressClickTimerRef.current = null;
      }, 0);

      if (!openRef.current) {
        openMenu();
      } else if (activeIndex >= 0 && options[activeIndex]) {
        commitOption(options[activeIndex]!);
      }
      return;
    }

    // Printable single-character type-ahead jump
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const state = typeaheadRef.current;
      if (state.timer !== null) {
        window.clearTimeout(state.timer);
      }
      state.buffer += event.key;
      state.timer = window.setTimeout(() => {
        state.buffer = '';
        state.timer = null;
      }, 500);

      const startFrom = open ? activeIndex : selectedIndex;
      const match = findTypeaheadIndex(options, state.buffer, startFrom);
      if (match >= 0) {
        if (open) {
          setActiveIndex(match);
        } else {
          const matchedOption = options[match];
          if (matchedOption && matchedOption.value !== value) {
            onChange(matchedOption.value);
          }
        }
      }
    }
  }

  const triggerClasses = [
    'input-control',
    floating ? 't-float-input' : size === 'sm' ? 'input-control--sm' : '',
    'select-dropdown-trigger',
    floating ? 'select-dropdown-trigger--floating' : '',
    open ? 'is-open' : '',
    error ? 'is-error' : '',
    't-focus-ring',
  ]
    .filter(Boolean)
    .join(' ');

  const opensUp = resolvedOrigin.startsWith('bottom-');
  const activeOptionId = open && activeIndex >= 0 ? `${id}-opt-${activeIndex}` : undefined;

  return (
    <div
      ref={wrapRef}
      className={`select-dropdown${open ? ' is-open' : ''}${className ? ` ${className}` : ''}`}
    >
      <input type="hidden" name={name} value={value} disabled={isDisabled} />

      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={activeOptionId}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        aria-invalid={error ? 'true' : undefined}
        aria-required={required ? 'true' : undefined}
        disabled={isDisabled}
        autoFocus={autoFocus}
        className={triggerClasses}
        onClick={() => {
          if (suppressNextClickRef.current) {
            suppressNextClickRef.current = false;
            if (suppressClickTimerRef.current !== null) {
              window.clearTimeout(suppressClickTimerRef.current);
              suppressClickTimerRef.current = null;
            }
            return;
          }
          if (openRef.current) {
            closeMenu();
          } else {
            openMenu();
          }
        }}
        onKeyDown={handleKeyDown}
      >
        <span
          className={`select-dropdown-value${isPlaceholder ? ' select-dropdown-value--placeholder' : ''}`}
        >
          {displayLabel}
        </span>
        <span className="select-dropdown-chevron" aria-hidden="true">
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.85"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M4 6.25 8 10.25 12 6.25" vectorEffect="non-scaling-stroke" />
          </svg>
        </span>
      </button>

      <div
        ref={menuRef}
        id={listboxId}
        role="listbox"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-hidden={!open || undefined}
        data-origin={resolvedOrigin}
        data-placement={opensUp ? 'top' : 'bottom'}
        className={`select-dropdown-menu t-dropdown${open ? ' is-open' : ''}${closing ? ' is-closing' : ''}`}
      >
        {options.map((option, index) => {
          const isSelected = option.value === value;
          const isHighlighted = open && index === activeIndex;
          return (
            <div
              key={option.value}
              id={`${id}-opt-${index}`}
              role="option"
              tabIndex={-1}
              aria-selected={isSelected}
              aria-disabled={option.disabled ? 'true' : undefined}
              data-highlighted={isHighlighted ? 'true' : undefined}
              className="select-dropdown-option"
              onMouseEnter={() => {
                if (!option.disabled) {
                  setActiveIndex(index);
                }
              }}
              onMouseDown={(event) => {
                // Keep focus on the combobox trigger while allowing smooth click commit
                event.preventDefault();
              }}
              onClick={() => commitOption(option)}
            >
              <span className="select-dropdown-option-label">{option.label}</span>
              {isSelected ? (
                <span className="select-dropdown-check" aria-hidden="true">
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.1"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M3.5 8.25 6.5 11.25 12.5 4.75" />
                  </svg>
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
