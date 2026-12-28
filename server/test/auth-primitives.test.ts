import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import {
  buildTotpUri,
  createCsrfPreHandler,
  CSRF_HEADER_NAME,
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
import { parseConfig } from '../src/platform/config/index.js';
import { createDevCaptureEmailService, createEmailService } from '../src/platform/email/index.js';

const TEST_HEX_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const OTHER_HEX_KEY = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const TEST_CSRF_SECRET = 'test-csrf-secret-value-at-least-32-characters-long';

const testConfig = parseConfig({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://eye_clinic_app:eye_clinic_app_dev@127.0.0.1:5433/eye_clinic_test',
  CSRF_SECRET: TEST_CSRF_SECRET,
});

describe('Step 2 auth crypto, TOTP, CSRF, and email primitives', () => {
  let appToClose: Awaited<ReturnType<typeof buildApp>> | undefined;

  afterEach(async () => {
    if (appToClose) {
      await appToClose.close();
      appToClose = undefined;
    }
  });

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
    // Formatting/case insensitive normalization matches stored hash
    const messyInput = `  ${first.code.toLowerCase().replace(/-/g, ' ')}  `;
    expect(normalizeRecoveryCode(messyInput)).toHaveLength(16);
    expect(hashRecoveryCode(messyInput)).toBe(first.hash);
    expect(normalizeRecoveryCode('0000-1111-OOOO-IIII')).toBeNull();
  });

  it('encrypts and decrypts TOTP secrets with AES-256-GCM and rejects tampering or wrong keys', () => {
    const secret = generateTotpSecret();
    const encrypted1 = encryptSecret(secret, TEST_HEX_KEY);
    const encrypted2 = encryptSecret(secret, TEST_HEX_KEY);

    // Unique random IV per encryption
    expect(encrypted1).not.toBe(encrypted2);
    expect(decryptSecret(encrypted1, TEST_HEX_KEY)).toBe(secret);
    expect(decryptSecret(encrypted2, TEST_HEX_KEY)).toBe(secret);

    // Wrong key fails GCM authentication
    expect(() => decryptSecret(encrypted1, OTHER_HEX_KEY)).toThrow();

    // Tampered ciphertext fails GCM authentication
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

    // First verification succeeds and returns exact timeStep
    const first = await verifyTotpCode({ token: code0, secret, nowMs: baseTimeMs });
    expect(first.valid).toBe(true);
    if (!first.valid) throw new Error('Expected valid TOTP');

    // Reusing the exact same code with afterTimeStep = first.timeStep is REJECTED
    const replay = await verifyTotpCode({
      token: code0,
      secret,
      afterTimeStep: first.timeStep,
      nowMs: baseTimeMs,
    });
    expect(replay.valid).toBe(false);

    // Even 10 seconds later (still inside drift window), reusing code0 is REJECTED
    const replayLater = await verifyTotpCode({
      token: code0,
      secret,
      afterTimeStep: first.timeStep,
      nowMs: baseTimeMs + 30_000,
    });
    expect(replayLater.valid).toBe(false);

    // Next time step (+30s) succeeds with strictly greater timeStep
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

    // Wrong / malformed codes fail
    expect((await verifyTotpCode({ token: '000000', secret, nowMs: baseTimeMs })).valid).toBe(false);
    expect((await verifyTotpCode({ token: 'abc123', secret, nowMs: baseTimeMs })).valid).toBe(false);
  });

  it('enforces session-bound CSRF tokens and Origin validation on state-changing routes', async () => {
    const tokenA = generateCsrfToken('session-a', TEST_CSRF_SECRET);
    expect(verifyCsrfToken(tokenA, 'session-a', TEST_CSRF_SECRET)).toBe(true);
    expect(verifyCsrfToken(tokenA, 'session-b', TEST_CSRF_SECRET)).toBe(false);
    expect(verifyCsrfToken(tokenA, 'session-a', 'different-secret-at-least-32-chars-long')).toBe(
      false,
    );

    appToClose = await buildApp({
      config: testConfig,
      checkDatabaseHealth: async () => true,
    });

    appToClose.addHook('onRequest', async (request) => {
      const sid = request.headers['x-test-session'];
      if (typeof sid === 'string') {
        request.principal = {
          userId: 'user-1',
          email: 'user@clinic.example',
          sessionId: sid,
          assignments: [],
        };
      }
    });

    appToClose.addHook(
      'preHandler',
      createCsrfPreHandler({
        allowedOrigins: [testConfig.APP_ORIGIN],
        csrfSecret: testConfig.CSRF_SECRET,
      }),
    );

    appToClose.get('/api/v1/csrf-test', async () => ({ ok: true }));
    appToClose.post('/api/v1/csrf-test', async () => ({ ok: true }));

    // GET passes without CSRF token
    const getRes = await appToClose.inject({
      method: 'GET',
      url: '/api/v1/csrf-test',
      headers: { 'x-test-session': 'session-a' },
    });
    expect(getRes.statusCode).toBe(200);

    // Cross-origin POST rejected even if unauthenticated
    const badOrigin = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/csrf-test',
      headers: { origin: 'https://evil.example' },
    });
    expect(badOrigin.statusCode).toBe(403);

    // Authenticated POST without CSRF token rejected
    const missingToken = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/csrf-test',
      headers: {
        origin: 'http://localhost:5173',
        'x-test-session': 'session-a',
      },
    });
    expect(missingToken.statusCode).toBe(403);

    // Authenticated POST with token bound to a DIFFERENT session rejected
    const wrongSessionToken = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/csrf-test',
      headers: {
        origin: 'http://localhost:5173',
        'x-test-session': 'session-b',
        [CSRF_HEADER_NAME]: tokenA,
      },
    });
    expect(wrongSessionToken.statusCode).toBe(403);

    // Authenticated POST with valid origin + matching session CSRF token succeeds
    const validPost = await appToClose.inject({
      method: 'POST',
      url: '/api/v1/csrf-test',
      headers: {
        origin: 'http://localhost:5173',
        'x-test-session': 'session-a',
        [CSRF_HEADER_NAME]: tokenA,
      },
    });
    expect(validPost.statusCode).toBe(200);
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

    const devEmail = createDevCaptureEmailService({
      nodeEnv: 'test',
      from: 'no-reply@eye-clinic.local',
    });

    await devEmail.send({
      to: 'staff@clinic.example',
      subject: 'Set your password',
      text: 'One-time link here',
      category: 'set_password',
    });

    expect(devEmail.getCaptured()).toHaveLength(1);
    expect(devEmail.getCaptured()[0]).toMatchObject({
      from: 'no-reply@eye-clinic.local',
      to: 'staff@clinic.example',
      category: 'set_password',
    });
  });
});
