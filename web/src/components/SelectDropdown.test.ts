import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FloatingSelectField } from './FloatingField.js';
import {
  SelectDropdown,
  findEdgeEnabledIndex,
  findNextEnabledIndex,
  findTypeaheadIndex,
  resolveDropdownOrigin,
  type SelectOption,
} from './SelectDropdown.js';

const SAMPLE_OPTIONS: readonly SelectOption[] = [
  { value: 'all', label: 'All statuses' },
  { value: 'active', label: 'Active only' },
  { value: 'paused', label: 'Paused only', disabled: true },
  { value: 'inactive', label: 'Inactive only' },
];

describe('SelectDropdown and Transitions.dev Menu dropdown', () => {
  it('navigates enabled options forward, backward, to edges, and via type-ahead', () => {
    expect(findNextEnabledIndex(SAMPLE_OPTIONS, 0, 1)).toBe(1);
    // Skips disabled index 2
    expect(findNextEnabledIndex(SAMPLE_OPTIONS, 1, 1)).toBe(3);
    // Wraps around cleanly
    expect(findNextEnabledIndex(SAMPLE_OPTIONS, 3, 1)).toBe(0);
    expect(findNextEnabledIndex(SAMPLE_OPTIONS, 3, -1)).toBe(1);

    expect(findEdgeEnabledIndex(SAMPLE_OPTIONS, 'first')).toBe(0);
    expect(findEdgeEnabledIndex(SAMPLE_OPTIONS, 'last')).toBe(3);
    expect(findEdgeEnabledIndex([{ value: 'x', label: 'Disabled', disabled: true }], 'first')).toBe(
      -1,
    );

    expect(findTypeaheadIndex(SAMPLE_OPTIONS, 'in', 0)).toBe(3);
    expect(findTypeaheadIndex(SAMPLE_OPTIONS, 'act', 0)).toBe(1);
    // Disabled options are skipped by type-ahead
    expect(findTypeaheadIndex(SAMPLE_OPTIONS, 'pau', 0)).toBe(-1);
    expect(findTypeaheadIndex(SAMPLE_OPTIONS, 'z', 0)).toBe(-1);
  });

  it('flips dropdown origin from top-* to bottom-* when near the bottom viewport edge', () => {
    // Plenty of room below -> keeps top-left
    expect(
      resolveDropdownOrigin('top-left', { top: 180, bottom: 220 }, 900, 180),
    ).toBe('top-left');

    // Tight room below, plenty above -> flips to bottom-left
    expect(
      resolveDropdownOrigin('top-left', { top: 760, bottom: 800 }, 860, 180),
    ).toBe('bottom-left');

    // Tight room below AND less room above -> stays top-left
    expect(
      resolveDropdownOrigin('top-left', { top: 40, bottom: 80 }, 160, 180),
    ).toBe('top-left');

    // Explicit bottom-right flips back to top-right when near top edge
    expect(
      resolveDropdownOrigin('bottom-right', { top: 40, bottom: 80 }, 900, 180),
    ).toBe('top-right');
  });

  it('renders Transitions.dev .t-dropdown hooks, combobox/listbox ARIA roles, and selected state checkmark', () => {
    const html = renderToStaticMarkup(
      createElement(SelectDropdown, {
        id: 'status-select',
        name: 'status',
        ariaLabel: 'Status',
        size: 'sm',
        value: 'active',
        options: SAMPLE_OPTIONS,
        onChange: () => {},
      }),
    );

    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-haspopup="listbox"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="status-select-listbox"');
    expect(html).toContain('select-dropdown-menu t-dropdown');
    expect(html).toContain('data-origin="top-left"');
    expect(html).toContain('role="listbox"');
    expect(html).toContain('role="option"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain('select-dropdown-check');
    expect(html).toContain('Active only');
    expect(html).toContain('All statuses');
    expect(html).toContain('Inactive only');
    expect(html).toContain('<input type="hidden" name="status" value="active"');
  });

  it('wires FloatingSelectField with Transitions.dev floating-label + menu-dropdown hooks', () => {
    const html = renderToStaticMarkup(
      createElement(FloatingSelectField, {
        id: 'home-branch',
        name: 'branchId',
        label: 'Home branch',
        value: 'b1',
        required: true,
        hint: 'Branch where the staff member is based.',
        options: [
          { value: 'b1', label: 'Main Eye Clinic (MAIN)' },
          { value: 'b2', label: 'West Annex (WEST)' },
        ],
        onChange: () => {},
      }),
    );

    expect(html).toContain('t-float-field t-float-field--always-lifted');
    expect(html).toContain('t-float-input select-dropdown-trigger select-dropdown-trigger--floating');
    expect(html).toContain('t-float-label');
    expect(html).toContain('Home branch');
    expect(html).toContain('select-dropdown-menu t-dropdown');
    expect(html).toContain('Main Eye Clinic (MAIN)');
    expect(html).toContain('West Annex (WEST)');
    expect(html).toContain('Branch where the staff member is based.');
  });
});
