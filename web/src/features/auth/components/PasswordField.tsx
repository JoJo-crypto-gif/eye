import { useId, useState, type ReactNode } from 'react';

export type PasswordFieldProps = {
  id: string;
  name: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: 'current-password' | 'new-password';
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  hint?: string;
  error?: string | null;
  placeholder?: string;
  enterKeyHint?: 'next' | 'done' | 'go';
  autoFocus?: boolean;
  showLeadingIcon?: boolean;
  labelExtra?: ReactNode;
};

/**
 * Accessible password field with optional leading lock icon, inline label action,
 * and Transitions.dev `.t-icon-swap` eye visibility toggle inside the input edge.
 */
export function PasswordField({
  id,
  name,
  label,
  value,
  onChange,
  autoComplete,
  required = true,
  minLength,
  maxLength = 128,
  hint,
  error,
  placeholder,
  enterKeyHint = 'done',
  autoFocus,
  showLeadingIcon = false,
  labelExtra,
}: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  const warningId = useId();
  const hintId = useId();
  const errorId = useId();

  const describedBy =
    [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined;

  return (
    <div className={`field t-input-wrap${error ? ' is-error' : ''}`}>
      <div className="field-label-row">
        <label htmlFor={id}>
          {label}
          {required ? <span aria-hidden="true"> *</span> : null}
        </label>
        {labelExtra}
      </div>
      <div className="password-row">
        {showLeadingIcon ? (
          <span className="input-leading-icon" aria-hidden="true">
            <svg
              width="15"
              height="15"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="4" y="9" width="12" height="8" rx="1.5" />
              <path d="M6.75 9V6.75a3.25 3.25 0 0 1 6.5 0V9" />
            </svg>
          </span>
        ) : null}
        <input
          id={id}
          name={name}
          type={visible ? 'text' : 'password'}
          className={`input-control input-control--with-trailing t-focus-ring t-input${showLeadingIcon ? ' input-control--with-icon' : ''}${error ? ' is-error' : ''}`}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          autoComplete={autoComplete}
          required={required}
          minLength={minLength}
          maxLength={maxLength}
          enterKeyHint={enterKeyHint}
          autoFocus={autoFocus}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy}
        />
        <button
          type="button"
          className="password-toggle-inline t-press t-focus-ring"
          aria-pressed={visible}
          aria-describedby={warningId}
          onClick={() => setVisible((prev) => !prev)}
        >
          <span className="t-icon-swap" data-state={visible ? 'b' : 'a'} aria-hidden="true">
            <span className="t-icon" data-icon="a">
              <svg
                width="15"
                height="15"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M2 10s3-5.25 8-5.25S18 10 18 10s-3 5.25-8 5.25S2 10 2 10Z" />
                <circle cx="10" cy="10" r="2.25" />
              </svg>
            </span>
            <span className="t-icon" data-icon="b">
              <svg
                width="15"
                height="15"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3 3l14 14" />
                <path d="M8.5 5.1A8.8 8.8 0 0 1 10 4.75c5 0 8 5.25 8 5.25a14.4 14.4 0 0 1-2.85 3.35" />
                <path d="M11.6 11.6a2.25 2.25 0 0 1-3.2-3.2" />
                <path d="M5.1 6.75A14.2 14.2 0 0 0 2 10s3 5.25 8 5.25c1.1 0 2.1-.22 3-.6" />
              </svg>
            </span>
          </span>
          <span>{visible ? 'Hide' : 'Show'}</span>
        </button>
      </div>
      <span id={warningId} className="visually-hidden">
        Showing your password displays the characters on screen.
      </span>
      {hint ? (
        <p id={hintId} className="field-hint">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
