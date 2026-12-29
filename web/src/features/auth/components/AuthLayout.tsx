import type { ReactNode } from 'react';
import { BrandMark } from '../../../components/BrandMark.js';

export type AuthLayoutProps = {
  labelledBy?: string;
  wide?: boolean;
  busy?: boolean;
  children: ReactNode;
};

const CAPABILITIES = ['Branches', 'Staff', 'Roles', 'MFA', 'Passkeys', 'Audit'] as const;

/**
 * Split-screen executive authentication layout:
 * - Desktop (>= 56rem): deep near-black brand & capability panel on the left,
 *   clean borderless form surface on the right.
 * - Mobile (< 56rem): compact brand header directly above the form.
 */
export function AuthLayout({ labelledBy, wide = false, busy = false, children }: AuthLayoutProps) {
  return (
    <div className="auth-split">
      <aside className="auth-brand-panel" aria-label="Eye Clinic ERP overview">
        <div className="auth-brand-header">
          <BrandMark large />
          <span className="auth-brand-wordmark">Eye Clinic</span>
        </div>

        <div className="auth-brand-hero">
          <h2 className="auth-brand-headline">
            One platform for your clinic branches, staff and access.
          </h2>
          <p className="auth-brand-lead">
            Manage branches, staff access, multi-factor security and audit trails today. Expand
            into leave, licences and clinical operations tomorrow — without changing tools.
          </p>
          <ul className="auth-capability-grid" aria-label="Core platform capabilities">
            {CAPABILITIES.map((item) => (
              <li key={item} className="auth-capability-item">
                {item}
              </li>
            ))}
          </ul>
        </div>

        <p className="auth-brand-copyright">&copy; 2026 Eye Clinic ERP</p>
      </aside>

      <main className="auth-form-panel">
        <section
          className={`auth-form-container${wide ? ' auth-form-container--wide' : ''}`}
          aria-labelledby={labelledBy}
          aria-busy={busy || undefined}
        >
          <div className="auth-mobile-brand">
            <BrandMark />
            <span className="auth-brand-wordmark">Eye Clinic ERP</span>
          </div>
          {children}
        </section>
      </main>
    </div>
  );
}
