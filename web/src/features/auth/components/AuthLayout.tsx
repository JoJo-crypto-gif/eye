import type { ReactNode } from 'react';
import loginHeroUrl from '../../../assets/login-hero.jpg';
import { BrandMark } from '../../../components/BrandMark.js';

export type AuthLayoutProps = {
  labelledBy?: string;
  wide?: boolean;
  busy?: boolean;
  children: ReactNode;
};

/**
 * Split-screen authentication layout:
 * - Desktop (>= 56rem): clean full-bleed Third Eyecare & Vision Centre brand photo on the left
 *   (no text overlay) and borderless form surface on the right.
 * - Mobile (< 56rem): compact brand header directly above the form.
 */
export function AuthLayout({ labelledBy, wide = false, busy = false, children }: AuthLayoutProps) {
  return (
    <div className="auth-split">
      <aside className="auth-brand-panel" aria-label="Third Eyecare & Vision Centre">
        <img
          src={loginHeroUrl}
          alt="Third Eyecare & Vision Centre"
          className="auth-brand-photo"
          fetchPriority="high"
        />
      </aside>

      <main className="auth-form-panel">
        <section
          className={`auth-form-container${wide ? ' auth-form-container--wide' : ''}`}
          aria-labelledby={labelledBy}
          aria-busy={busy || undefined}
        >
          <div className="auth-mobile-brand">
            <BrandMark />
            <span className="auth-brand-wordmark">Third Eyecare &amp; Vision Centre</span>
          </div>
          {children}
        </section>
      </main>
    </div>
  );
}
