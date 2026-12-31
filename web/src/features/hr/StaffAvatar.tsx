import { useEffect, useState } from 'react';
import { getStaffPhotoUrl } from '../../api/staff.js';

export function getStaffInitials(firstName: string, lastName: string): string {
  const first = firstName.trim().charAt(0);
  const last = lastName.trim().charAt(0);
  return `${first}${last}`.toUpperCase() || 'ST';
}

export type StaffAvatarProps = {
  staffId?: string;
  photoVersion?: string | null;
  /** Optional local object-URL preview before upload. */
  previewUrl?: string | null;
  firstName: string;
  lastName: string;
  size?: 'sm' | 'md' | 'lg';
  tone?: 'default' | 'brand' | 'inactive';
  /** Set true when placed immediately beside the staff member's visible name. */
  decorative?: boolean;
};

/**
 * Circular staff avatar displaying the sanitized profile photo with an automatic
 * initials fallback when no photo exists or if loading fails.
 */
export function StaffAvatar({
  staffId,
  photoVersion,
  previewUrl,
  firstName,
  lastName,
  size = 'sm',
  tone = 'default',
  decorative = false,
}: StaffAvatarProps) {
  const imageSrc = previewUrl ?? (staffId && photoVersion ? getStaffPhotoUrl(staffId, photoVersion) : null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  useEffect(() => {
    if (imageSrc !== failedSrc) {
      setFailedSrc(null);
    }
  }, [imageSrc, failedSrc]);

  const showImage = imageSrc !== null && failedSrc !== imageSrc;
  const fullName = `${firstName} ${lastName}`.trim() || 'Staff member';
  const classes = [
    'staff-avatar',
    size === 'md' ? 'staff-avatar--md' : size === 'lg' ? 'staff-avatar--lg' : '',
    tone === 'brand' ? 'staff-avatar--brand' : tone === 'inactive' ? 'staff-avatar--inactive' : '',
    showImage ? 'staff-avatar--photo' : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (showImage) {
    return (
      <span className={classes} aria-hidden={decorative || undefined}>
        <img
          src={imageSrc}
          alt={decorative ? '' : `${fullName} profile photo`}
          className="staff-avatar-img"
          loading="lazy"
          decoding="async"
          onError={() => setFailedSrc(imageSrc)}
        />
      </span>
    );
  }

  return (
    <span
      className={classes}
      aria-hidden={decorative ? true : undefined}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : fullName}
    >
      {getStaffInitials(firstName, lastName)}
    </span>
  );
}
