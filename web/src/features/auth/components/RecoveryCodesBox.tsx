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
      'Eye Clinic ERP — One-Time MFA Recovery Codes',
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
    <div className="alert alert--warn" role="region" aria-label="One-time recovery codes">
      <strong>Save your recovery codes now</strong>
      <p style={{ marginBlock: '0.375rem 0.5rem' }}>
        These one-time codes are shown only once. Store them securely in case you lose access to
        your authenticator app or passkey.
      </p>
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
