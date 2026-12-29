import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { CopyButton } from './CopyButton.js';

export type TotpQrCodeProps = {
  otpauthUri: string;
  secret: string;
};

export function TotpQrCode({ otpauthUri, secret }: TotpQrCodeProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(otpauthUri, { width: 200, margin: 1, errorCorrectionLevel: 'M' })
      .then((url) => {
        if (!cancelled) {
          setQrDataUrl(url);
          setQrError(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setQrError(
            'Unable to render QR code. Enter the manual key below in your authenticator app.',
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [otpauthUri]);

  return (
    <div className="qr-box">
      {qrDataUrl ? (
        <div className="qr-frame">
          <img
            src={qrDataUrl}
            alt="QR code to scan with your authenticator app"
            width={196}
            height={196}
          />
        </div>
      ) : qrError ? (
        <p className="field-hint">{qrError}</p>
      ) : (
        <p className="field-hint" role="status" aria-live="polite">
          Generating QR code…
        </p>
      )}
      <p className="field-hint">Or enter this setup key manually:</p>
      <div className="secret-row">
        <code className="secret-code">{secret}</code>
        <CopyButton value={secret} label="Copy key" ariaLabel="Copy authenticator setup key" />
      </div>
    </div>
  );
}
