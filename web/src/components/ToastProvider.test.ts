import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TOAST_DURATIONS,
  MAX_VISIBLE_TOASTS,
  ToastProvider,
  createToastRecord,
  enqueueToast,
  resolveToastDurationMs,
  useToast,
  type ToastApi,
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
});
