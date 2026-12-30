import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TOAST_DURATIONS,
  MAX_VISIBLE_TOASTS,
  ToastProvider,
  createToastRecord,
  enqueueToast,
  resolveToastDurationMs,
  syncClosingToasts,
  useToast,
  type ToastApi,
  type ToastRecord,
} from './ToastProvider.js';

describe('ToastProvider and Transitions.dev toast notifications', () => {
  it('resolves default and custom auto-dismiss durations safely', () => {
    expect(resolveToastDurationMs('success')).toBe(DEFAULT_TOAST_DURATIONS.success);
    expect(resolveToastDurationMs('info')).toBe(DEFAULT_TOAST_DURATIONS.info);
    expect(resolveToastDurationMs('warn')).toBe(DEFAULT_TOAST_DURATIONS.warn);
    expect(resolveToastDurationMs('error')).toBe(DEFAULT_TOAST_DURATIONS.error);

    expect(resolveToastDurationMs('success', 6500)).toBe(6500);
    expect(resolveToastDurationMs('info', 0)).toBe(0);
    expect(resolveToastDurationMs('success', -50)).toBe(DEFAULT_TOAST_DURATIONS.success);
    expect(resolveToastDurationMs('error', Number.NaN)).toBe(DEFAULT_TOAST_DURATIONS.error);
  });

  it('creates toast records with defaults and explicit overrides', () => {
    const defaultRecord = createToastRecord({ message: 'Saved changes.' });
    expect(defaultRecord.kind).toBe('info');
    expect(defaultRecord.phase).toBe('entering');
    expect(defaultRecord.durationMs).toBe(DEFAULT_TOAST_DURATIONS.info);
    expect(defaultRecord.id).toMatch(/^toast-\d+$/);

    const successRecord = createToastRecord(
      { kind: 'success', message: 'Created branch "Madina Branch" (MAD-01).', durationMs: 5000 },
      { id: 't-1', phase: 'open' },
    );
    expect(successRecord).toEqual({
      id: 't-1',
      kind: 'success',
      message: 'Created branch "Madina Branch" (MAD-01).',
      durationMs: 5000,
      phase: 'open',
    });
  });

  it('prepends newest toasts and marks oldest active toasts beyond MAX_VISIBLE_TOASTS as closing', () => {
    let list = [
      createToastRecord({ kind: 'success', message: 'Toast 4' }, { id: 't4', phase: 'open' }),
      createToastRecord({ kind: 'success', message: 'Toast 3' }, { id: 't3', phase: 'open' }),
      createToastRecord({ kind: 'success', message: 'Toast 2' }, { id: 't2', phase: 'open' }),
      createToastRecord({ kind: 'success', message: 'Toast 1' }, { id: 't1', phase: 'open' }),
    ];
    expect(list.length).toBe(MAX_VISIBLE_TOASTS);

    const newest = createToastRecord(
      { kind: 'info', message: 'Toast 5' },
      { id: 't5', phase: 'entering' },
    );
    const { items, evictedIds } = enqueueToast(list, newest, MAX_VISIBLE_TOASTS);
    list = items;

    expect(list.map((item) => item.id)).toEqual(['t5', 't4', 't3', 't2', 't1']);
    expect(evictedIds).toEqual(['t1']);
    expect(list.find((item) => item.id === 't1')?.phase).toBe('closing');
    expect(list.filter((item) => item.phase !== 'closing')).toHaveLength(MAX_VISIBLE_TOASTS);
  });

  it('renders top-center Transitions.dev toast cards with semantic icons and live regions', () => {
    const html = renderToStaticMarkup(
      createElement(
        ToastProvider,
        {
          initialToasts: [
            createToastRecord(
              { kind: 'success', message: 'Created branch "Madina Branch" (MAD-01).' },
              { id: 't-ok', phase: 'open' },
            ),
            createToastRecord(
              { kind: 'error', message: 'Could not save changes.' },
              { id: 't-err', phase: 'open' },
            ),
          ],
        },
        createElement('div', null, 'App body'),
      ),
    );

    expect(html).toContain('class="toast-viewport"');
    expect(html).toContain('aria-label="Notifications"');
    expect(html).toContain('toast-card--success t-toast is-open');
    expect(html).toContain('data-open="true"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('Created branch &quot;Madina Branch&quot; (MAD-01).');
    expect(html).toContain('toast-icon-badge--success');

    expect(html).toContain('toast-card--error t-toast is-open');
    expect(html).toContain('role="alert"');
    expect(html).toContain('aria-live="assertive"');
    expect(html).toContain('Could not save changes.');
    expect(html).toContain('aria-label="Dismiss notification"');
  });

  it('keeps the toast live regions mounted in the page even when no toasts are active', () => {
    const html = renderToStaticMarkup(
      createElement(ToastProvider, null, createElement('main', null, 'Empty')),
    );
    expect(html).toContain('Empty');
    expect(html).toContain('class="toast-viewport"');
    expect(html).toContain('aria-label="Notifications"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('aria-live="assertive"');
    expect(html).not.toContain('toast-card');
  });

  it('provides a safe no-op useToast fallback outside ToastProvider for isolated component renders', () => {
    let captured: ToastApi | null = null;
    function Probe() {
      captured = useToast();
      return createElement('span', null, 'probe');
    }

    const html = renderToStaticMarkup(createElement(Probe));
    expect(html).toContain('probe');
    expect(captured).not.toBeNull();
    expect(captured!.success('Test')).toBe('');
    expect(() => captured!.dismiss('missing')).not.toThrow();
    expect(() => captured!.clearAll()).not.toThrow();
  });

  it('removes all evicted toasts via the closing effect when 5+ toasts arrive, leaving no hidden ones behind', () => {
    vi.useFakeTimers();
    try {
      const timers = new Map<string, ReturnType<typeof setTimeout>>();
      let toasts: ToastRecord[] = [];

      const runSync = (reducedMotion = false) => {
        syncClosingToasts({
          toasts,
          timers,
          reducedMotion,
          closeMs: 280,
          scheduleTimeout: (fn, ms) => setTimeout(fn, ms),
          cancelTimeout: (timer) => clearTimeout(timer),
          removeIds: (ids) => {
            toasts = toasts.filter((item) => !ids.has(item.id));
          },
        });
      };

      // Enqueue 7 toasts in rapid succession (exceeding MAX_VISIBLE_TOASTS = 4)
      for (let i = 1; i <= 7; i += 1) {
        const next = createToastRecord(
          { kind: 'success', message: `Saved item ${i}` },
          { id: `t${i}`, phase: 'open' },
        );
        toasts = enqueueToast(toasts, next, MAX_VISIBLE_TOASTS).items;
        runSync(false);
      }

      // 3 oldest toasts (t1, t2, t3) are closing and each has a scheduled removal timer
      expect(toasts.filter((item) => item.phase === 'closing').map((item) => item.id)).toEqual([
        't3',
        't2',
        't1',
      ]);
      expect(timers.size).toBe(3);

      // Once the close duration elapses, all evicted toasts are removed and zero hidden ones remain
      vi.advanceTimersByTime(280);
      runSync(false);

      expect(toasts.map((item) => item.id)).toEqual(['t7', 't6', 't5', 't4']);
      expect(toasts.every((item) => item.phase === 'open')).toBe(true);
      expect(timers.size).toBe(0);

      const rendered = renderToStaticMarkup(
        createElement(ToastProvider, { initialToasts: toasts }, createElement('div', null, 'Body')),
      );
      expect((rendered.match(/class="toast-card /g) ?? []).length).toBe(MAX_VISIBLE_TOASTS);
      expect(rendered).not.toContain('data-open="false"');
      expect(rendered).not.toContain('Saved item 1');
      expect(rendered).not.toContain('Saved item 2');
      expect(rendered).not.toContain('Saved item 3');

      // Under reduced motion, pushing 5+ toasts strips evicted toasts immediately with 0 pending timers
      for (let i = 8; i <= 10; i += 1) {
        const next = createToastRecord(
          { kind: 'info', message: `Reduced item ${i}` },
          { id: `t${i}`, phase: 'open' },
        );
        toasts = enqueueToast(toasts, next, MAX_VISIBLE_TOASTS).items;
        runSync(true);
      }
      expect(toasts.map((item) => item.id)).toEqual(['t10', 't9', 't8', 't7']);
      expect(toasts.every((item) => item.phase === 'open')).toBe(true);
      expect(timers.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
