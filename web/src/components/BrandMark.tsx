export type BrandMarkProps = {
  large?: boolean;
};

/**
 * Crisp geometric ophthalmic emblem used across auth mobile header, sidebar, and drawer.
 * Decorative (`aria-hidden="true"`), paired with text title.
 */
export function BrandMark({ large = false }: BrandMarkProps) {
  return (
    <span className={`brand-mark${large ? ' brand-mark--lg' : ''}`} aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M2.5 12s3.6-6.25 9.5-6.25S21.5 12 21.5 12s-3.6 6.25-9.5 6.25S2.5 12 2.5 12Z" />
        <circle cx="12" cy="12" r="3.4" />
        <circle cx="12" cy="12" r="1.45" fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
}
