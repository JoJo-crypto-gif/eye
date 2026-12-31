import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  computeRowMenuPosition,
  findEdgeMenuActionIndex,
  findMenuActionIndex,
  RowActionsMenu,
} from './RowActionsMenu.js';

describe('RowActionsMenu (vertical 3-dots kebab + Transitions.dev dropdown)', () => {
  it('opens below right-aligned by default and flips upward to bottom-right near viewport bottom', () => {
    const below = computeRowMenuPosition(
      { top: 180, bottom: 212, left: 1200, right: 1232 },
      { width: 1440, height: 900 },
      { width: 184, height: 112 },
    );
    expect(below).toEqual({
      top: 218,
      left: 1048,
      origin: 'top-right',
    });

    const flippedUp = computeRowMenuPosition(
      { top: 820, bottom: 852, left: 1200, right: 1232 },
      { width: 1440, height: 900 },
      { width: 184, height: 120 },
    );
    expect(flippedUp).toEqual({
      top: 694,
      left: 1048,
      origin: 'bottom-right',
    });

    // Clamps horizontally inside narrow phone viewport so the menu never clips off the left edge
    const clampedPhone = computeRowMenuPosition(
      { top: 240, bottom: 272, left: 80, right: 112 },
      { width: 390, height: 844 },
      { width: 184, height: 100 },
    );
    expect(clampedPhone.left).toBe(10);
    expect(clampedPhone.origin).toBe('top-right');
  });

  it('traverses enabled menu items cleanly with ArrowDown, ArrowUp, Home, and End while skipping disabled items', () => {
    const items = [
      { disabled: false },
      { disabled: true },
      { disabled: false },
      { disabled: true },
    ];

    expect(findEdgeMenuActionIndex(items, 'first')).toBe(0);
    expect(findEdgeMenuActionIndex(items, 'last')).toBe(2);
    expect(findMenuActionIndex(items, 0, 1)).toBe(2);
    expect(findMenuActionIndex(items, 2, 1)).toBe(0);
    expect(findMenuActionIndex(items, 0, -1)).toBe(2);
    expect(findMenuActionIndex([{ disabled: true }], 0, 1)).toBe(-1);
  });

  it('renders accessible vertical 3-dots trigger, Transitions.dev .t-dropdown menu, native hr separator, and disabled reason', () => {
    const html = renderToStaticMarkup(
      createElement(RowActionsMenu, {
        ariaLabel: 'Actions for HR Manager',
        items: [
          { id: 'edit', label: 'Edit', icon: 'edit', onSelect: () => {} },
          {
            id: 'delete',
            label: 'Delete',
            icon: 'trash',
            danger: true,
            disabled: true,
            disabledReason: 'Remove all user assignments before deleting this role',
            separatorBefore: true,
            onSelect: () => {},
          },
        ],
      }),
    );

    expect(html).toContain('aria-label="Actions for HR Manager"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('row-actions-trigger t-press t-press--icon t-focus-ring');
    expect(html).toContain('role="menu"');
    expect(html).toContain('row-actions-menu t-dropdown');
    expect(html).toContain('data-origin="top-right"');
    expect(html).toContain('role="menuitem"');
    expect(html).toContain('<hr class="row-actions-sep" aria-hidden="true"/>');
    expect(html).toContain('>Edit<');
    expect(html).toContain('>Delete<');
    expect(html).toContain('row-actions-item--danger');
    expect(html).toContain('disabled=""');
    expect(html).toContain('Remove all user assignments before deleting this role');
  });

  it('renders nothing when no items are permitted for the current role', () => {
    const html = renderToStaticMarkup(
      createElement(RowActionsMenu, {
        ariaLabel: 'Actions for branch',
        items: [],
      }),
    );
    expect(html).toBe('');
  });
});
