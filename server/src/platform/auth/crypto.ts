import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { hash as argon2Hash, verify as argon2Verify, type Options as Argon2Options } from '@node-rs/argon2';
import { AppError } from '../http/errors.js';

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;

// OWASP Argon2id baseline (algorithm: 2 === Argon2id; avoids ambient const enum under isolatedModules)
const ARGON2ID_OPTIONS: Argon2Options = {
  algorithm: 2,
  memoryCost: 19_456, // 19 MiB
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
};

export function assertValidPasswordPolicy(password: string): void {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw AppError.validation(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long`);
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw AppError.validation(`Password must be at most ${MAX_PASSWORD_LENGTH} characters long`);
  }
}

export async function hashPassword(password: string): Promise<string> {
  assertValidPasswordPolicy(password);
  return argon2Hash(password, ARGON2ID_OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  if (password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    return false;
  }
  try {
    return await argon2Verify(passwordHash, password, ARGON2ID_OPTIONS);
  } catch {
    return false;
  }
}

export function hashToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function generateOpaqueToken(byteLength = 32): { raw: string; hash: string } {
  if (byteLength < 16) {
    throw new Error('Opaque tokens must be at least 16 random bytes (128 bits)');
  }
  const raw = randomBytes(byteLength).toString('base64url');
  return { raw, hash: hashToken(raw) };
}

/**
 * 32-character unambiguous base32 alphabet (excludes 0, O, 1, I).
 * 16 characters * 5 bits/character = 80 exact bits of CSPRNG entropy (10 random bytes),
 * safe for SHA-256 hash storage without brute-force exposure.
 */
export const RECOVERY_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const RECOVERY_CODE_ENTROPY_BYTES = 10; // 80 bits
export const RECOVERY_CODE_CHAR_LENGTH = 16;

function encodeBase32Unambiguous(bytes: Buffer): string {
  let result = '';
  let bitBuffer = 0;
  let bitCount = 0;

  for (const byte of bytes) {
    bitBuffer = (bitBuffer << 8) | byte;
    bitCount += 8;
    while (bitCount >= 5) {
      bitCount -= 5;
      const index = (bitBuffer >> bitCount) & 0x1f;
      result += RECOVERY_CODE_ALPHABET[index]!;
    }
  }

  return result;
}

export function formatRecoveryCode(normalized: string): string {
  return normalized.match(/.{1,4}/g)?.join('-') ?? normalized;
}

export function normalizeRecoveryCode(input: string): string | null {
  const cleaned = input.trim().toUpperCase().replace(/[\s-]+/g, '');
  if (cleaned.length !== RECOVERY_CODE_CHAR_LENGTH) {
    return null;
  }
  for (const ch of cleaned) {
    if (!RECOVERY_CODE_ALPHABET.includes(ch)) {
      return null;
    }
  }
  return cleaned;
}

export function hashRecoveryCode(code: string): string {
  const normalized = normalizeRecoveryCode(code);
  if (!normalized) {
    throw AppError.validation('Invalid recovery code format');
  }
  return hashToken(`recovery:${normalized}`);
}

export function generateRecoveryCodes(count = 10): Array<{ code: string; hash: string }> {
  const seen = new Set<string>();
  const codes: Array<{ code: string; hash: string }> = [];

  while (codes.length < count) {
    const rawBytes = randomBytes(RECOVERY_CODE_ENTROPY_BYTES);
    const normalized = encodeBase32Unambiguous(rawBytes);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    const formatted = formatRecoveryCode(normalized);
    codes.push({
      code: formatted,
      hash: hashToken(`recovery:${normalized}`),
    });
  }

  return codes;
}

const AES_GCM_VERSION = 'v1';
const AES_GCM_IV_BYTES = 12;
const AES_GCM_TAG_BYTES = 16;

function parseEncryptionKey(hexKey: string): Buffer {
  if (!/^[0-9a-fA-F]{64}$/.test(hexKey)) {
    throw new Error('Encryption key must be a 64-character hex string (32 bytes)');
  }
  return Buffer.from(hexKey, 'hex');
}

export function encryptSecret(plaintext: string, hexKey: string): string {
  const key = parseEncryptionKey(hexKey);
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${AES_GCM_VERSION}:${iv.toString('hex')}:${authTag.toString('hex')}:${ciphertext.toString('hex')}`;
}

export function decryptSecret(encrypted: string, hexKey: string): string {
  const key = parseEncryptionKey(hexKey);
  const parts = encrypted.split(':');
  if (parts.length !== 4 || parts[0] !== AES_GCM_VERSION) {
    throw new Error('Invalid encrypted secret format');
  }

  const iv = Buffer.from(parts[1]!, 'hex');
  const authTag = Buffer.from(parts[2]!, 'hex');
  const ciphertext = Buffer.from(parts[3]!, 'hex');

  if (iv.length !== AES_GCM_IV_BYTES || authTag.length !== AES_GCM_TAG_BYTES) {
    throw new Error('Invalid encrypted secret parameters');
  }

  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}
