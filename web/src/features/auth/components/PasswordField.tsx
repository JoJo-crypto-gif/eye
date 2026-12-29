import { useId, useState } from 'react';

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
  enterKeyHint?: 'next' | 'done' | 'go';
  autoFocus?: boolean;
};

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
  enterKeyHint = 'done',
  autoFocus,
}: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  const warningId = useId();
  const hintId = useId();
  const errorId = useId();

  const describedBy = [hint ? hintId : null, error ? errorId : null]
    .filter(Boolean)
    .join(' ') || undefined;

  return (
    <div className={`field t-input-wrap${error ? ' is-error' : ''}`}>
      <label htmlFor={id}>
        {label}
        {required ? <span aria-hidden="true"> *</span> : null}
      </label>
      <div className="password-row">
        <input
          id={id}
          name={name}
          type={visible ? 'text' : 'password'}
          className={`input-control t-focus-ring t-input${error ? ' is-error' : ''}`}
          value={value}
          onChange={(event) => onChange(event.target.value)}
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
          className="password-toggle t-press t-focus-ring"
          aria-pressed={visible}
          aria-describedby={warningId}
          onClick={() => setVisible((prev) => !prev)}
        >
          {visible ? 'Hide' : 'Show'}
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
