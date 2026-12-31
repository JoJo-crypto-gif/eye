import { useId, type InputHTMLAttributes, type ReactNode } from 'react';
import {
  SelectDropdown,
  type DropdownOrigin,
  type SelectOption,
} from './SelectDropdown.js';

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i;

function computeIsValid(
  type: string,
  value: string,
  minLength?: number,
  pattern?: string,
): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  if (minLength !== undefined && trimmed.length < minLength) return false;
  if (type === 'email') {
    return EMAIL_RE.test(trimmed);
  }
  if (pattern) {
    try {
      return new RegExp(`^(?:${pattern})$`).test(trimmed);
    } catch {
      return true;
    }
  }
  return true;
}

export type FloatingFieldProps = {
  id?: string;
  name: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: InputHTMLAttributes<HTMLInputElement>['type'];
  required?: boolean;
  code?: boolean;
  leadingIcon?: ReactNode;
  hint?: string;
  /** Optional confirmation text shown via Transitions.dev `.t-float-help` once value is valid. */
  validHint?: string;
  error?: string | null;
  describedByExtra?: string;
  className?: string;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  inputMode?: InputHTMLAttributes<HTMLInputElement>['inputMode'];
  autoComplete?: string;
  autoCorrect?: 'on' | 'off';
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  spellCheck?: boolean;
  autoFocus?: boolean;
  enterKeyHint?: InputHTMLAttributes<HTMLInputElement>['enterKeyHint'];
  disabled?: boolean;
  readOnly?: boolean;
};

/**
 * Transitions.dev `.t-float-field` text/email/code/date input.
 * Uses pure CSS `:focus-within`, `:not(:placeholder-shown)`, and `:autofill` (with `placeholder=" "`),
 * instant focus border feedback, and optional `data-valid` helper cross-fade.
 */
export function FloatingField({
  id: providedId,
  name,
  label,
  value,
  onChange,
  type = 'text',
  required = false,
  code = false,
  leadingIcon,
  hint,
  validHint,
  error,
  describedByExtra,
  className,
  minLength,
  maxLength,
  pattern,
  inputMode,
  autoComplete,
  autoCorrect,
  autoCapitalize,
  spellCheck,
  autoFocus,
  enterKeyHint,
  disabled,
  readOnly,
}: FloatingFieldProps) {
  const generatedId = useId();
  const id = providedId ?? generatedId;
  const hintId = useId();
  const errorId = useId();

  const hasValidSwap = Boolean(validHint);
  const isValid =
    hasValidSwap && !error ? computeIsValid(type, value, minLength, pattern) : false;
  const alwaysLifted = type === 'date' || type === 'time' || type === 'datetime-local';

  const describedBy =
    [describedByExtra ?? null, hint || validHint ? hintId : null, error ? errorId : null]
      .filter(Boolean)
      .join(' ') || undefined;

  const fieldClasses = [
    'field',
    't-float-field',
    leadingIcon ? 't-float-field--with-icon' : '',
    alwaysLifted ? 't-float-field--always-lifted' : '',
    error ? 'is-error' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const inputClasses = [
    'input-control',
    't-float-input',
    't-focus-ring',
    leadingIcon ? 'input-control--with-icon' : '',
    code ? 'input-control--code' : '',
    error ? 'is-error' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={fieldClasses} data-valid={isValid ? '' : undefined}>
      <div className="t-float-control">
        {leadingIcon ? (
          <span className="input-leading-icon" aria-hidden="true">
            {leadingIcon}
          </span>
        ) : null}
        <input
          id={id}
          name={name}
          type={type}
          className={inputClasses}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder=" "
          required={required}
          minLength={minLength}
          maxLength={maxLength}
          pattern={pattern}
          inputMode={inputMode}
          autoComplete={autoComplete}
          autoCorrect={autoCorrect}
          autoCapitalize={autoCapitalize}
          spellCheck={spellCheck}
          autoFocus={autoFocus}
          enterKeyHint={enterKeyHint}
          disabled={disabled}
          readOnly={readOnly}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy}
        />
        <label htmlFor={id} className="t-float-label">
          {label}
          {required ? <span aria-hidden="true"> *</span> : null}
        </label>
      </div>

      {hasValidSwap ? (
        <div id={hintId} className="t-float-help">
          <span className="t-float-hint">{hint ?? ''}</span>
          <span className="t-float-ok">{validHint}</span>
        </div>
      ) : hint ? (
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

export type FloatingSelectFieldProps = {
  id?: string;
  name: string;
  label: string;
  value: string;
  options: readonly SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
  hint?: string;
  error?: string | null;
  autoFocus?: boolean;
  disabled?: boolean;
  origin?: DropdownOrigin;
  className?: string;
};

/**
 * Transitions.dev `.t-float-field` + `05-menu-dropdown` select control so form dropdowns
 * share floating-label geometry and smooth origin-aware menus without native OS popups.
 */
export function FloatingSelectField({
  id: providedId,
  name,
  label,
  value,
  options,
  onChange,
  placeholder,
  required = false,
  hint,
  error,
  autoFocus,
  disabled,
  origin,
  className,
}: FloatingSelectFieldProps) {
  const generatedId = useId();
  const id = providedId ?? generatedId;
  const labelId = useId();
  const hintId = useId();
  const errorId = useId();

  const describedBy =
    [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined;

  return (
    <div
      className={`field t-float-field t-float-field--always-lifted${error ? ' is-error' : ''}${className ? ` ${className}` : ''}`}
    >
      <div className="t-float-control">
        <SelectDropdown
          id={id}
          name={name}
          value={value}
          options={options}
          onChange={onChange}
          placeholder={placeholder}
          ariaLabelledBy={labelId}
          ariaDescribedBy={describedBy}
          required={required}
          autoFocus={autoFocus}
          disabled={disabled}
          floating
          error={Boolean(error)}
          origin={origin}
        />
        <label id={labelId} htmlFor={id} className="t-float-label">
          {label}
          {required ? <span aria-hidden="true"> *</span> : null}
        </label>
      </div>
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

export type FloatingTextareaFieldProps = {
  id?: string;
  name: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  required?: boolean;
  hint?: string;
  error?: string | null;
  className?: string;
  maxLength?: number;
  autoComplete?: string;
  disabled?: boolean;
  readOnly?: boolean;
};

/**
 * Transitions.dev `.t-float-field` resizable multiline `<textarea>` input for free-form
 * fields like residential addresses (`autocomplete="street-address"`).
 */
export function FloatingTextareaField({
  id: providedId,
  name,
  label,
  value,
  onChange,
  rows = 2,
  required = false,
  hint,
  error,
  className,
  maxLength,
  autoComplete,
  disabled,
  readOnly,
}: FloatingTextareaFieldProps) {
  const generatedId = useId();
  const id = providedId ?? generatedId;
  const hintId = useId();
  const errorId = useId();

  const describedBy =
    [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined;

  return (
    <div
      className={`field t-float-field${error ? ' is-error' : ''}${className ? ` ${className}` : ''}`}
    >
      <div className="t-float-control">
        <textarea
          id={id}
          name={name}
          rows={rows}
          className={`input-control t-float-input t-float-textarea t-focus-ring${error ? ' is-error' : ''}`}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder=" "
          required={required}
          maxLength={maxLength}
          autoComplete={autoComplete}
          disabled={disabled}
          readOnly={readOnly}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy}
        />
        <label htmlFor={id} className="t-float-label">
          {label}
          {required ? <span aria-hidden="true"> *</span> : null}
        </label>
      </div>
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
