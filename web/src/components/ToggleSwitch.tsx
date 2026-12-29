import { useState } from 'react';

export type ToggleSwitchProps = {
  id?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;
  disabled?: boolean;
};

/**
 * Accessible Transitions.dev `.t-toggle` switch (`27-toggle.md`).
 * Adds `.is-init` only after the first user interaction so mount never plays
 * an unwanted off-state bounce animation.
 */
export function ToggleSwitch({
  id,
  checked,
  onChange,
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
  disabled = false,
}: ToggleSwitchProps) {
  const [interacted, setInteracted] = useState(false);

  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
      disabled={disabled}
      className={`t-toggle t-focus-ring${interacted ? ' is-init' : ''}`}
      data-on={checked ? 'true' : 'false'}
      onClick={() => {
        setInteracted(true);
        onChange(!checked);
      }}
    >
      <span className="t-toggle-thumb" aria-hidden="true" />
    </button>
  );
}
