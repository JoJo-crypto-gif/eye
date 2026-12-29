import { describe, expect, it } from 'vitest';
import {
  buildTotpUri,
  decryptSecret,
  encryptSecret,
  generateCsrfToken,
  generateOpaqueToken,
  generateRecoveryCodes,
  generateTotpCode,
  generateTotpSecret,
  hashPassword,
  hashRecoveryCode,
  hashToken,
  normalizeRecoveryCode,
  RECOVERY_CODE_ALPHABET,
  RECOVERY_CODE_CHAR_LENGTH,
  RECOVERY_CODE_ENTROPY_BYTES,
  verifyCsrfToken,
  verifyPassword,
  verifyTotpCode,
} from '../src/platform/auth/index.js';
import { createDevCaptureEmailService, createEmailService } from '../src/platform/email/index.js';

const TEST_HEX_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const OTHER_HEX_KEY = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const TEST_CSRF_SECRET = 'test-csrf-secret-value-at-least-32-characters-long';

describe('Step 2 auth crypto, TOTP, CSRF token, and email primitives', () => {
  it('hashes and verifies passwords with Argon2id and enforces length bounds', async () => {
    await expect(hashPassword('too-short')).rejects.toThrow(/at least 12/);
    await expect(hashPassword('x'.repeat(129))).rejects.toThrow(/at most 128/);

    const hash = await hashPassword('Correct-Horse-Battery-99!');
    expect(hash.startsWith('$argon2id$')).toBe(true);

    expect(await verifyPassword(hash, 'Correct-Horse-Battery-99!')).toBe(true);
    expect(await verifyPassword(hash, 'Wrong-Password-99!')).toBe(false);
    expect(await verifyPassword('not-a-valid-phc-hash', 'Correct-Horse-Battery-99!')).toBe(false);
  });

  it('generates opaque tokens and 80-bit recovery codes with SHA-256 hashes', () => {
    const token = generateOpaqueToken(32);
    expect(token.raw.length).toBeGreaterThanOrEqual(43);
    expect(token.hash).toBe(hashToken(token.raw));

    // Verify recovery code entropy design: 10 random bytes = 80 bits = 16 base32 chars
    expect(RECOVERY_CODE_ENTROPY_BYTES * 8).toBe(80);
    expect(RECOVERY_CODE_ALPHABET.length).toBe(32);
    expect(RECOVERY_CODE_CHAR_LENGTH * Math.log2(RECOVERY_CODE_ALPHABET.length)).toBe(80);

    const codes = generateRecoveryCodes(10);
    expect(codes).toHaveLength(10);
    const uniqueHashes = new Set(codes.map((item) => item.hash));
    expect(uniqueHashes.size).toBe(10);

    const first = codes[0]!;
    expect(first.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const messyInput = `  ${first.code.toLowerCase().replace(/-/g, ' ')}  `;
    expect(normalizeRecoveryCode(messyInput)).toHaveLength(16);
    expect(hashRecoveryCode(messyInput)).toBe(first.hash);
    expect(normalizeRecoveryCode('0000-1111-OOOO-IIII')).toBeNull();
  });

  it('encrypts and decrypts TOTP secrets with AES-256-GCM and rejects tampering or wrong keys', () => {
    const secret = generateTotpSecret();
    const encrypted1 = encryptSecret(secret, TEST_HEX_KEY);
    const encrypted2 = encryptSecret(secret, TEST_HEX_KEY);

    expect(encrypted1).not.toBe(encrypted2);
    expect(decryptSecret(encrypted1, TEST_HEX_KEY)).toBe(secret);
    expect(decryptSecret(encrypted2, TEST_HEX_KEY)).toBe(secret);

    expect(() => decryptSecret(encrypted1, OTHER_HEX_KEY)).toThrow();

    const parts = encrypted1.split(':');
    const lastChar = parts[3]!.slice(-1) === 'a' ? 'b' : 'a';
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:${parts[3]!.slice(0, -1)}${lastChar}`;
    expect(() => decryptSecret(tampered, TEST_HEX_KEY)).toThrow();
  });

  it('generates and verifies TOTP codes and rejects reused or older time steps', async () => {
    const secret = generateTotpSecret();
    const uri = buildTotpUri({
      issuer: 'Eye Clinic ERP',
      email: 'doctor@clinic.example',
      secret,
    });
    expect(uri).toContain('otpauth://totp/');
    expect(uri).toContain('Eye%20Clinic%20ERP');

    const baseTimeMs = 1_767_000_000_000;
    const code0 = await generateTotpCode({ secret, nowMs: baseTimeMs });
    expect(code0).toMatch(/^\d{6}$/);

    const first = await verifyTotpCode({ token: code0, secret, nowMs: baseTimeMs });
    expect(first.valid).toBe(true);
    if (!first.valid) throw new Error('Expected valid TOTP');

    const replay = await verifyTotpCode({
      token: code0,
      secret,
      afterTimeStep: first.timeStep,
      nowMs: baseTimeMs,
    });
    expect(replay.valid).toBe(false);

    const replayLater = await verifyTotpCode({
      token: code0,
      secret,
      afterTimeStep: first.timeStep,
      nowMs: baseTimeMs + 30_000,
    });
    expect(replayLater.valid).toBe(false);

    const nextCode = await generateTotpCode({ secret, nowMs: baseTimeMs + 30_000 });
    const nextResult = await verifyTotpCode({
      token: nextCode,
      secret,
      afterTimeStep: first.timeStep,
      nowMs: baseTimeMs + 30_000,
    });
    expect(nextResult.valid).toBe(true);
    if (nextResult.valid) {
      expect(nextResult.timeStep).toBe(first.timeStep + 1);
    }

    expect((await verifyTotpCode({ token: '000000', secret, nowMs: baseTimeMs })).valid).toBe(false);
    expect((await verifyTotpCode({ token: 'abc123', secret, nowMs: baseTimeMs })).valid).toBe(false);
  });

  it('generates and verifies HMAC-SHA256 session-bound CSRF tokens', () => {
    const tokenA = generateCsrfToken('session-a', TEST_CSRF_SECRET);
    const tokenA2 = generateCsrfToken('session-a', TEST_CSRF_SECRET);
    // Random per-token salt produces distinct tokens that both verify for the same session
    expect(tokenA).not.toBe(tokenA2);
    expect(verifyCsrfToken(tokenA, 'session-a', TEST_CSRF_SECRET)).toBe(true);
    expect(verifyCsrfToken(tokenA2, 'session-a', TEST_CSRF_SECRET)).toBe(true);
    expect(verifyCsrfToken(tokenA, 'session-b', TEST_CSRF_SECRET)).toBe(false);
    expect(verifyCsrfToken(tokenA, 'session-a', 'different-secret-at-least-32-chars-long')).toBe(
      false,
    );
    expect(verifyCsrfToken(undefined, 'session-a', TEST_CSRF_SECRET)).toBe(false);
    expect(verifyCsrfToken('malformed', 'session-a', TEST_CSRF_SECRET)).toBe(false);
  });

  it('captures emails in dev/test and strictly refuses DevCaptureEmailService in production', async () => {
    expect(() =>
      createDevCaptureEmailService({
        nodeEnv: 'production',
        from: 'no-reply@clinic.com',
      }),
    ).toThrow(/cannot be used in production/i);

    expect(() =>
      createEmailService({
        NODE_ENV: 'production',
        EMAIL_TRANSPORT: 'dev_capture',
        EMAIL_FROM: 'no-reply@clinic.com',
      }),
    ).toThrow(/prohibited in production/i);

    const testLogs: string[] = [];
    const testEmail = createDevCaptureEmailService({
      nodeEnv: 'test',
      from: 'no-reply@eye-clinic.local',
      logToConsole: (line) => testLogs.push(line),
    });

    await testEmail.send({
      to: 'staff@clinic.example',
      subject: 'Set your password',
      text: 'One-time link: http://localhost:5173/reset-password?token=test-only',
      category: 'set_password',
    });

    expect(testEmail.getCaptured()).toHaveLength(1);
    expect(testEmail.getCaptured()[0]).toMatchObject({
      from: 'no-reply@eye-clinic.local',
      to: 'staff@clinic.example',
      category: 'set_password',
    });
    // Must stay silent in test mode (prints to console in development only)
    expect(testLogs).toHaveLength(0);

    const devLogs: string[] = [];
    const devEmail = createDevCaptureEmailService({
      nodeEnv: 'development',
      from: 'no-reply@eye-clinic.local',
      logToConsole: (line) => devLogs.push(line),
    });

    await devEmail.send({
      to: 'doctor@clinic.example',
      subject: 'Reset your Eye Clinic ERP password',
      text: 'Use this link: http://localhost:5173/reset-password?token=dev-token-123',
      category: 'password_reset',
    });

    expect(devEmail.getCaptured()).toHaveLength(1);
    expect(devLogs).toHaveLength(1);
    expect(devLogs[0]).toContain('doctor@clinic.example');
    expect(devLogs[0]).toContain('password_reset');
    expect(devLogs[0]).toContain('http://localhost:5173/reset-password?token=dev-token-123');
  });
});
