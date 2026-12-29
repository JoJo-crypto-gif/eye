import type { TotpSetupResponse } from '@eye-clinic/shared';
import { useState } from 'react';
import {
  confirmTotpSetup,
  getPasskeyRegisterOptions,
  startTotpSetup,
  verifyPasskeyRegister,
} from '../../../api/auth.js';
import { formatAuthError } from '../errors.js';
import {
  createPasskeyCredential,
  extractRpIdFromOptions,
  formatWebAuthnError,
  isWebAuthnSupported,
  signalUnknownCredentialSafe,
} from '../webauthn.js';
import { RecoveryCodesBox } from './RecoveryCodesBox.js';
import { SlidingTabs } from './SlidingTabs.js';
import { SuccessCheck } from './SuccessCheck.js';
import { TotpQrCode } from './TotpQrCode.js';

type SetupTab = 'totp' | 'passkey';

export type MfaEnrolmentEvent = {
  factor: 'totp' | 'passkey';
  recoveryCodes: string[] | null;
  rotatedToVerified: boolean;
};

/**
 * Shared post-enrolment handler for TOTP and passkey setup.
 * Immediately surfaces recovery codes (hiding any Cancel button) and invokes `onEnrolled`
 * so parent MFA status and recovery-code counts update at once, while deferring `onCompleted`
 * until the user acknowledges saving one-time recovery codes.
 */
export async function applyMfaEnrolmentResult(params: {
  factor: 'totp' | 'passkey';
  recoveryCodes: string[] | null | undefined;
  csrfToken?: string;
  showRecoveryCodes: (codes: string[], rotated: boolean) => void;
  resetInlineFields?: () => void;
  onEnrolled?: (info: MfaEnrolmentEvent) => void | Promise<void>;
  onCompleted: (info: { rotatedToVerified: boolean }) => void | Promise<void>;
}): Promise<void> {
  const rotated = Boolean(params.csrfToken);
  const codes =
    params.recoveryCodes && params.recoveryCodes.length > 0 ? params.recoveryCodes : null;

  if (codes) {
    params.showRecoveryCodes(codes, rotated);
  }

  await params.onEnrolled?.({
    factor: params.factor,
    recoveryCodes: codes,
    rotatedToVerified: rotated,
  });

  if (!codes) {
    params.resetInlineFields?.();
    await params.onCompleted({ rotatedToVerified: rotated });
  }
}

export type MfaSetupFlowProps = {
  mode: 'pending_setup' | 'manage';
  allowTotp?: boolean;
  allowPasskey?: boolean;
  /**
   * Fires immediately once the server confirms MFA enrolment (even while recovery codes
   * are still displayed) so parent security status and recovery code counts refresh at once.
   */
  onEnrolled?: (info: MfaEnrolmentEvent) => void | Promise<void>;
  /**
   * Fires when the enrolment flow finishes (immediately if no recovery codes were issued,
   * or after the user acknowledges saving their one-time recovery codes).
   */
  onCompleted: (info: { rotatedToVerified: boolean }) => void | Promise<void>;
  /**
   * Optional cancel callback rendered only before enrolment completes.
   * Automatically hidden while one-time recovery codes are displayed.
   */
  onCancel?: () => void;
  cancelLabel?: string;
  /** Initial recovery codes (used by unit tests verifying recovery-code presentation state). */
  initialRecoveryCodes?: string[] | null;
};

export function MfaSetupFlow({
  mode,
  allowTotp = true,
  allowPasskey = true,
  onEnrolled,
  onCompleted,
  onCancel,
  cancelLabel = 'Cancel setup',
  initialRecoveryCodes = null,
}: MfaSetupFlowProps) {
  const passkeySupported = isWebAuthnSupported();
  const initialTab: SetupTab = allowTotp ? 'totp' : 'passkey';

  const [tab, setTab] = useState<SetupTab>(initialTab);
  const [totpSetup, setTotpSetup] = useState<TotpSetupResponse | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [passkeyLabel, setPasskeyLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingRecoveryCodes, setPendingRecoveryCodes] = useState<string[] | null>(
    initialRecoveryCodes,
  );
  const [pendingRotated, setPendingRotated] = useState(false);

  async function handleStartTotp() {
    setError(null);
    setBusy(true);
    try {
      const setup = await startTotpSetup();
      setTotpSetup(setup);
      setTotpCode('');
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Could not start authenticator setup.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmTotp(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const result = await confirmTotpSetup(totpCode.trim());
      await applyMfaEnrolmentResult({
        factor: 'totp',
        recoveryCodes: result.recoveryCodes,
        csrfToken: result.csrfToken,
        showRecoveryCodes: (codes, rotated) => {
          setPendingRecoveryCodes(codes);
          setPendingRotated(rotated);
        },
        resetInlineFields: () => {
          setTotpSetup(null);
          setTotpCode('');
        },
        onEnrolled,
        onCompleted,
      });
    } catch (err: unknown) {
      setError(formatAuthError(err, 'Invalid authenticator code. Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleRegisterPasskey(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const label = passkeyLabel.trim();
    if (label.length === 0) {
      setError('Enter a recognizable label for this passkey (for example, "Clinic Laptop").');
      return;
    }

    setError(null);
    setBusy(true);
    let rpId: string | null = null;
    let credentialResponse: Record<string, unknown> | null = null;

    try {
      const { options } = await getPasskeyRegisterOptions();
      rpId = extractRpIdFromOptions(options);
      credentialResponse = await createPasskeyCredential(options);
    } catch (err: unknown) {
      setError(formatWebAuthnError(err));
      setBusy(false);
      return;
    }

    try {
      const result = await verifyPasskeyRegister({
        label,
        response: credentialResponse,
      });
      setPasskeyLabel('');
      await applyMfaEnrolmentResult({
        factor: 'passkey',
        recoveryCodes: result.recoveryCodes,
        csrfToken: result.csrfToken,
        showRecoveryCodes: (codes, rotated) => {
          setPendingRecoveryCodes(codes);
          setPendingRotated(rotated);
        },
        onEnrolled,
        onCompleted,
      });
    } catch (err: unknown) {
      await signalUnknownCredentialSafe(rpId, credentialResponse.id);
      setError(formatAuthError(err, 'Could not register passkey on the server.'));
    } finally {
      setBusy(false);
    }
  }

  if (pendingRecoveryCodes) {
    return (
      <div>
        <div className="success-banner">
          <SuccessCheck />
          <div>
            <strong>Multi-factor authentication enabled</strong>
            <p className="field-hint">
              {mode === 'pending_setup'
                ? 'Your session is now verified. Save these recovery codes before continuing.'
                : 'Your new factor is active. Save these one-time recovery codes now.'}
            </p>
          </div>
        </div>
        <RecoveryCodesBox
          codes={pendingRecoveryCodes}
          acknowledgeLabel={
            mode === 'pending_setup'
              ? 'I saved my recovery codes — continue'
              : 'Done — I saved my recovery codes'
          }
          onAcknowledge={async () => {
            const rotated = pendingRotated;
            setPendingRecoveryCodes(null);
            setPendingRotated(false);
            setTotpSetup(null);
            setTotpCode('');
            await onCompleted({ rotatedToVerified: rotated });
          }}
        />
      </div>
    );
  }

  const tabs: Array<{ value: SetupTab; label: string }> = [];
  if (allowTotp) tabs.push({ value: 'totp', label: 'Authenticator app' });
  if (allowPasskey) tabs.push({ value: 'passkey', label: 'Passkey' });

  return (
    <div>
      {tabs.length > 1 ? (
        <div style={{ marginBlockEnd: '1.125rem' }}>
          <SlidingTabs
            ariaLabel="MFA enrolment method"
            value={tab}
            onChange={(next) => {
              setTab(next);
              setError(null);
            }}
            options={tabs}
          />
        </div>
      ) : null}

      {error ? (
        <div className="alert alert--error" role="alert">
          {error}
        </div>
      ) : null}

      {tab === 'totp' && allowTotp ? (
        totpSetup ? (
          <form onSubmit={handleConfirmTotp}>
            <TotpQrCode otpauthUri={totpSetup.otpauthUri} secret={totpSetup.secret} />
            <div className="field">
              <label htmlFor="totp-confirm-code">
                Enter the 6-digit code from your authenticator app <span aria-hidden="true">*</span>
              </label>
              <input
                id="totp-confirm-code"
                name="code"
                type="text"
                className="input-control input-control--code t-focus-ring"
                value={totpCode}
                onChange={(event) => {
                  setTotpCode(event.target.value);
                  if (error) setError(null);
                }}
                inputMode="numeric"
                autoComplete="one-time-code"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                pattern="[0-9\s\-]{6,12}"
                required
                enterKeyHint="done"
                autoFocus
              />
            </div>
            <div className="btn-row">
              <button
                type="submit"
                className="btn btn--primary t-press t-focus-ring"
                disabled={busy}
              >
                {busy ? 'Verifying…' : 'Verify and enable authenticator'}
              </button>
              <button
                type="button"
                className="btn btn--secondary btn--sm t-press t-focus-ring"
                onClick={handleStartTotp}
                disabled={busy}
              >
                Generate new key
              </button>
            </div>
          </form>
        ) : (
          <div>
            <p className="field-hint" style={{ marginBlockEnd: '1rem' }}>
              Use an authenticator app (such as Google Authenticator, 1Password, or Microsoft
              Authenticator) to generate 6-digit verification codes.
            </p>
            <button
              type="button"
              className="btn btn--primary t-press t-focus-ring"
              onClick={handleStartTotp}
              disabled={busy}
            >
              {busy ? 'Starting setup…' : 'Set up authenticator app'}
            </button>
          </div>
        )
      ) : null}

      {tab === 'passkey' && allowPasskey ? (
        passkeySupported ? (
          <form onSubmit={handleRegisterPasskey}>
            <p className="field-hint" style={{ marginBlockEnd: '1rem' }}>
              Register a hardware security key or device passkey (Touch ID, Windows Hello, Face ID).
              User verification is required and supports both MFA and passwordless sign-in.
            </p>
            <div className="field">
              <label htmlFor="passkey-label">
                Passkey label <span aria-hidden="true">*</span>
              </label>
              <input
                id="passkey-label"
                name="label"
                type="text"
                className="input-control t-focus-ring"
                value={passkeyLabel}
                onChange={(event) => {
                  setPasskeyLabel(event.target.value);
                  if (error) setError(null);
                }}
                placeholder="e.g. Reception Laptop or YubiKey"
                maxLength={80}
                required
                enterKeyHint="done"
              />
            </div>
            <button
              type="submit"
              className="btn btn--primary t-press t-focus-ring"
              disabled={busy}
            >
              {busy ? 'Waiting for passkey…' : 'Register passkey'}
            </button>
          </form>
        ) : (
          <div className="alert alert--warn" role="status">
            This browser or context does not support WebAuthn passkeys. Ensure you are on HTTPS or
            localhost, or set up an authenticator app instead.
          </div>
        )
      ) : null}

      {onCancel ? (
        <button
          type="button"
          className="btn btn--link t-focus-ring"
          style={{ marginBlockStart: '0.5rem' }}
          onClick={onCancel}
          disabled={busy}
        >
          {cancelLabel}
        </button>
      ) : null}
    </div>
  );
}
