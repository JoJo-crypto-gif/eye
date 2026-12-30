import { CopyButton } from './CopyButton.js';

export type RecoveryCodesBoxProps = {
  codes: readonly string[];
  onAcknowledge?: () => void;
  acknowledgeLabel?: string;
};

export function RecoveryCodesBox({
  codes,
  onAcknowledge,
  acknowledgeLabel = 'I have saved these recovery codes',
}: RecoveryCodesBoxProps) {
  const formattedText = codes.join('\n');

  function handleDownload() {
    const content = [
      'Third Eyecare & Vision Centre — One-Time MFA Recovery Codes',
      'Store these codes in a safe place. Each code can only be used once.',
      '',
      ...codes,
      '',
    ].join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'eye-clinic-recovery-codes.txt';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="recovery-panel" role="region" aria-label="One-time recovery codes">
      <div className="recovery-panel-head">
        <svg
          className="alert-icon"
          width="20"
          height="20"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M10 3 2.5 16.5h15L10 3Z" />
          <path d="M10 8v3.75M10 14.25h.01" />
        </svg>
        <div>
          <p className="recovery-panel-title">Save your recovery codes now</p>
          <p className="recovery-panel-desc">
            These one-time codes are shown only once. Store them securely in case you lose access
            to your authenticator app or passkey.
          </p>
        </div>
      </div>

      <ul className="recovery-grid">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>

      <div className="btn-row">
        <CopyButton
          value={formattedText}
          label="Copy all codes"
          ariaLabel="Copy all ten recovery codes"
        />
        <button
          type="button"
          className="btn btn--secondary btn--sm t-press t-focus-ring"
          onClick={handleDownload}
        >
          Download .txt
        </button>
        {onAcknowledge ? (
          <button
            type="button"
            className="btn btn--primary btn--sm t-press t-focus-ring"
            onClick={onAcknowledge}
          >
            {acknowledgeLabel}
          </button>
        ) : null}
      </div>
    </div>
  );
}
