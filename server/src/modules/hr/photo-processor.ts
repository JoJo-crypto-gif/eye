import { createHash } from 'node:crypto';
import {
  STAFF_PHOTO_MAX_STORED_BYTES,
  STAFF_PHOTO_MAX_UPLOAD_BYTES,
} from '@eye-clinic/shared';
import sharp, { type Metadata } from 'sharp';
import { AppError } from '../../platform/http/errors.js';

const MAX_INPUT_PIXELS = 25_000_000;
const OUTPUT_DIMENSION = 512;

export type ProcessedStaffPhoto = {
  data: Buffer;
  contentType: 'image/webp';
  byteSize: number;
  sha256: string;
  photoVersion: string;
};

/**
 * Verifies leading magic bytes for JPEG, PNG, or WebP before invoking native decoding.
 * Blocks SVGs, HTML/XML, PDFs, GIFs, and arbitrary binary payloads disguised with image MIME headers.
 */
export function hasSupportedImageMagicBytes(buffer: Buffer): boolean {
  if (buffer.byteLength < 12) {
    return false;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return true;
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return true;
  }

  // WebP: RIFF....WEBP
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return true;
  }

  return false;
}

/**
 * Validates, auto-orients, EXIF/GPS-strips, crops/resizes to max 512x512, and re-encodes
 * an uploaded staff profile image into clean WebP bytes.
 */
export async function processStaffPhoto(rawBuffer: Buffer): Promise<ProcessedStaffPhoto> {
  if (!Buffer.isBuffer(rawBuffer) || rawBuffer.byteLength === 0) {
    throw AppError.validation('Profile photo file is empty');
  }

  if (rawBuffer.byteLength > STAFF_PHOTO_MAX_UPLOAD_BYTES) {
    throw AppError.payloadTooLarge('Profile photo must be 2 MB or smaller');
  }

  if (!hasSupportedImageMagicBytes(rawBuffer)) {
    throw AppError.validation('Profile photo must be a valid JPEG, PNG, or WebP image');
  }

  let metadata: Metadata;
  try {
    metadata = await sharp(rawBuffer, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: 'error',
      pages: 1,
    }).metadata();
  } catch {
    throw AppError.validation(
      'Profile photo could not be decoded. Upload a valid JPEG, PNG, or WebP image under 25 megapixels.',
    );
  }

  if (
    (metadata.format !== 'jpeg' && metadata.format !== 'png' && metadata.format !== 'webp') ||
    !metadata.width ||
    !metadata.height ||
    metadata.width < 1 ||
    metadata.height < 1
  ) {
    throw AppError.validation('Profile photo must be a valid JPEG, PNG, or WebP image');
  }

  const encodeAtQuality = async (quality: number): Promise<Buffer> =>
    sharp(rawBuffer, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: 'error',
      pages: 1,
    })
      // Apply EXIF orientation before re-encoding; sharp strips all EXIF/GPS/XMP metadata
      // by default because `.withMetadata()` is intentionally never called.
      .rotate()
      .resize(OUTPUT_DIMENSION, OUTPUT_DIMENSION, {
        fit: 'cover',
        position: 'attention',
        withoutEnlargement: true,
      })
      .webp({ quality, effort: 4 })
      .toBuffer();

  let output: Buffer;
  try {
    output = await encodeAtQuality(82);
    if (output.byteLength > STAFF_PHOTO_MAX_STORED_BYTES) {
      output = await encodeAtQuality(66);
    }
  } catch {
    throw AppError.validation(
      'Profile photo could not be processed. Upload a valid JPEG, PNG, or WebP image.',
    );
  }

  if (output.byteLength === 0 || output.byteLength > STAFF_PHOTO_MAX_STORED_BYTES) {
    throw AppError.validation('Processed profile photo exceeds the 512 KB storage limit');
  }

  const sha256 = createHash('sha256').update(output).digest('hex');

  return {
    data: output,
    contentType: 'image/webp',
    byteSize: output.byteLength,
    sha256,
    photoVersion: sha256.slice(0, 16),
  };
}
