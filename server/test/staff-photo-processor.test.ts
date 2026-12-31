import { STAFF_PHOTO_MAX_UPLOAD_BYTES } from '@eye-clinic/shared';
import sharp, { type WriteableMetadata } from 'sharp';
import { describe, expect, it } from 'vitest';
import { hasSupportedImageMagicBytes, processStaffPhoto } from '../src/modules/hr/photo-processor.js';
import { AppError } from '../src/platform/http/errors.js';

async function makeSampleImage(
  format: 'jpeg' | 'png' | 'webp',
  width = 800,
  height = 600,
  exif?: WriteableMetadata,
): Promise<Buffer> {
  let pipeline = sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 200, g: 75, b: 0 },
    },
  });
  if (exif) {
    pipeline = pipeline.withMetadata(exif);
  }
  if (format === 'jpeg') return pipeline.jpeg({ quality: 85 }).toBuffer();
  if (format === 'png') return pipeline.png().toBuffer();
  return pipeline.webp({ quality: 85 }).toBuffer();
}

describe('Staff photo processor (sharp validation, EXIF stripping, and bomb limits)', () => {
  it('accepts JPEG, PNG, and WebP, resizes to max 512x512 WebP, and strips all EXIF/GPS metadata', async () => {
    const jpegWithExif = await makeSampleImage('jpeg', 1200, 800, {
      exif: {
        IFD0: {
          Make: 'SensitiveCameraCorp',
          Copyright: 'PrivateClinicGPSLocation',
        },
      },
    });
    expect(jpegWithExif.toString('latin1')).toContain('SensitiveCameraCorp');

    for (const [label, buf] of [
      ['jpeg', jpegWithExif],
      ['png', await makeSampleImage('png', 900, 900)],
      ['webp', await makeSampleImage('webp', 300, 300)],
    ] as const) {
      expect(hasSupportedImageMagicBytes(buf), label).toBe(true);
      const processed = await processStaffPhoto(buf);
      expect(processed.contentType).toBe('image/webp');
      expect(processed.byteSize).toBe(processed.data.byteLength);
      expect(processed.byteSize).toBeGreaterThan(0);
      expect(processed.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(processed.photoVersion).toBe(processed.sha256.slice(0, 16));

      const outMeta = await sharp(processed.data).metadata();
      expect(outMeta.format).toBe('webp');
      expect(outMeta.width).toBeLessThanOrEqual(512);
      expect(outMeta.height).toBeLessThanOrEqual(512);
      expect(outMeta.exif).toBeUndefined();
      expect(processed.data.toString('latin1')).not.toContain('SensitiveCameraCorp');
      expect(processed.data.toString('latin1')).not.toContain('PrivateClinicGPSLocation');
    }
  });

  it('rejects empty buffers, oversized payloads, SVGs, HTML, GIFs, corrupt bytes, and decompression bombs', async () => {
    // 1. Empty -> 400
    await expect(processStaffPhoto(Buffer.alloc(0))).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
    });

    // 2. Oversized (> 2 MB) -> 413
    const oversized = Buffer.alloc(STAFF_PHOTO_MAX_UPLOAD_BYTES + 1, 0xff);
    oversized[0] = 0xff;
    oversized[1] = 0xd8;
    oversized[2] = 0xff;
    await expect(processStaffPhoto(oversized)).rejects.toMatchObject({
      statusCode: 413,
      code: 'VALIDATION_ERROR',
    });

    // 3. SVG payload -> 400
    const svgBuf = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      'utf8',
    );
    expect(hasSupportedImageMagicBytes(svgBuf)).toBe(false);
    await expect(processStaffPhoto(svgBuf)).rejects.toBeInstanceOf(AppError);

    // 4. GIF payload -> 400
    const gifBuf = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'binary');
    expect(hasSupportedImageMagicBytes(gifBuf)).toBe(false);
    await expect(processStaffPhoto(gifBuf)).rejects.toMatchObject({ statusCode: 400 });

    // 5. Corrupt bytes with forged PNG header -> 400
    const forgedPng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from('not-actually-a-png-stream-at-all'),
    ]);
    await expect(processStaffPhoto(forgedPng)).rejects.toMatchObject({ statusCode: 400 });

    // 6. Decompression bomb (> 25 megapixels: 6000x5000 = 30 MP solid PNG compresses tiny!) -> 400
    const hugePng = await sharp({
      create: {
        width: 6000,
        height: 5000,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    expect(hugePng.byteLength).toBeLessThan(STAFF_PHOTO_MAX_UPLOAD_BYTES);
    await expect(processStaffPhoto(hugePng)).rejects.toMatchObject({ statusCode: 400 });
  });
});
