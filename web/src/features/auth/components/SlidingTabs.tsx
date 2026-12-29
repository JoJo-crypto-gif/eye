import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

export type SlidingTabOption<TValue extends string> = {
  value: TValue;
  label: string;
};

export type SlidingTabsProps<TValue extends string> = {
  ariaLabel: string;
  options: ReadonlyArray<SlidingTabOption<TValue>>;
  value: TValue;
  onChange: (next: TValue) => void;
};

/**
 * Transitions.dev `.t-tabs` segmented control with sub-pixel positioning,
 * webfont/resize/display-scale sync, and keyboard arrow navigation.
 */
export function SlidingTabs<TValue extends string>({
  ariaLabel,
  options,
  value,
  onChange,
}: SlidingTabsProps<TValue>) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLSpanElement | null>(null);
  const tabRefs = useRef<Map<TValue, HTMLButtonElement>>(new Map());
  const mountedRef = useRef(false);

  const movePill = useCallback((targetValue: TValue, animate: boolean) => {
    const list = listRef.current;
    const pill = pillRef.current;
    const tab = tabRefs.current.get(targetValue);
    if (!list || !pill || !tab) return;

    const listRect = list.getBoundingClientRect();
    const tabRect = tab.getBoundingClientRect();
    const borderLeft = parseFloat(window.getComputedStyle(list).borderLeftWidth) || 0;
    const left = Math.max(0, tabRect.left - listRect.left - borderLeft);
    const width = tabRect.width;

    if (!animate) {
      const prevTransition = pill.style.transition;
      pill.style.transition = 'none';
      pill.style.transform = `translateX(${left}px)`;
      pill.style.width = `${width}px`;
      void pill.offsetWidth;
      pill.style.transition = prevTransition;
    } else {
      pill.style.transform = `translateX(${left}px)`;
      pill.style.width = `${width}px`;
    }
  }, []);

  useLayoutEffect(() => {
    movePill(value, mountedRef.current);
    mountedRef.current = true;
  }, [value, options.length, movePill]);

  useEffect(() => {
    const syncInstant = () => movePill(value, false);
    window.addEventListener('resize', syncInstant);

    let resizeObserver: ResizeObserver | undefined;
    const listEl = listRef.current;
    if (listEl && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(syncInstant);
      resizeObserver.observe(listEl);
      for (const tabEl of tabRefs.current.values()) {
        resizeObserver.observe(tabEl);
      }
    }

    let attrObserver: MutationObserver | undefined;
    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
      attrObserver = new MutationObserver(() => {
        window.requestAnimationFrame(syncInstant);
      });
      attrObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-size', 'data-density', 'data-radius', 'data-contrast'],
      });
    }

    let cancelled = false;
    if (typeof document !== 'undefined' && 'fonts' in document && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) syncInstant();
      });
    }

    return () => {
      cancelled = true;
      window.removeEventListener('resize', syncInstant);
      resizeObserver?.disconnect();
      attrObserver?.disconnect();
    };
  }, [value, movePill]);

  function handleKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    const nextIndex = (index + delta + options.length) % options.length;
    const nextOption = options[nextIndex];
    if (!nextOption) return;
    onChange(nextOption.value);
    tabRefs.current.get(nextOption.value)?.focus();
  }

  return (
    <div ref={listRef} className="t-tabs" role="tablist" aria-label={ariaLabel}>
      <span ref={pillRef} className="t-tabs-pill" aria-hidden="true" />
      {options.map((option, index) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            ref={(node) => {
              if (node) {
                tabRefs.current.set(option.value, node);
              } else {
                tabRefs.current.delete(option.value);
              }
            }}
            type="button"
            role="tab"
            className="t-tab t-focus-ring"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
