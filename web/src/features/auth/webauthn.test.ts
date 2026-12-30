import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiClientError,
  ApiNetworkError,
  CSRF_SESSION_CHANGED_MESSAGE,
  NETWORK_ERROR_MESSAGE,
} from '../../api/client.js';
import { formatAuthError, isReauthRequiredError } from './errors.js';
import {
  authenticateWithPasskeyCredential,
  createPasskeyCredential,
  extractRpIdFromOptions,
  signalUnknownCredentialSafe,
} from './webauthn.js';

describe('WebAuthn client adapter & auth error formatting', () => {
  const originalPublicKeyCredential = (globalThis as Record<string, unknown>).PublicKeyCredential;
  const originalNavigator = globalThis.navigator;

  afterEach(() => {
    if (originalPublicKeyCredential === undefined) {
      delete (globalThis as Record<string, unknown>).PublicKeyCredential;
    } else {
      (globalThis as Record<string, unknown>).PublicKeyCredential = originalPublicKeyCredential;
    }
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true,
      writable: true,
    });
    vi.restoreAllMocks();
  });

  it('extracts rpId strictly from server-provided request or creation options', () => {
    expect(extractRpIdFromOptions({ rpId: 'clinic.example.com' })).toBe('clinic.example.com');
    expect(extractRpIdFromOptions({ rp: { id: 'eye.clinic.example', name: 'Eye Clinic' } })).toBe(
      'eye.clinic.example',
    );
    expect(extractRpIdFromOptions({})).toBeNull();
  });

  it('calls native parseCreationOptionsFromJSON, navigator.credentials.create, and credential.toJSON()', async () => {
    const parsedOptions = { challenge: new Uint8Array([1, 2, 3]) };
    const parseCreation = vi.fn().mockReturnValue(parsedOptions);
    const toJSON = vi.fn().mockReturnValue({ id: 'cred-abc', type: 'public-key' });
    const createMock = vi.fn().mockResolvedValue({ toJSON });

    (globalThis as Record<string, unknown>).PublicKeyCredential = {
      parseCreationOptionsFromJSON: parseCreation,
    };
    Object.defineProperty(globalThis, 'navigator', {
      value: { credentials: { create: createMock } },
      configurable: true,
      writable: true,
    });

    const result = await createPasskeyCredential({ rp: { id: 'localhost' }, challenge: 'abc' });
    expect(parseCreation).toHaveBeenCalledWith({ rp: { id: 'localhost' }, challenge: 'abc' });
    expect(createMock).toHaveBeenCalledWith({ publicKey: parsedOptions, signal: undefined });
    expect(result).toEqual({ id: 'cred-abc', type: 'public-key' });
  });

  it('calls native parseRequestOptionsFromJSON, navigator.credentials.get, and credential.toJSON()', async () => {
    const parsedOptions = { challenge: new Uint8Array([4, 5, 6]) };
    const parseRequest = vi.fn().mockReturnValue(parsedOptions);
    const toJSON = vi.fn().mockReturnValue({ id: 'cred-xyz', type: 'public-key' });
    const getMock = vi.fn().mockResolvedValue({ toJSON });

    (globalThis as Record<string, unknown>).PublicKeyCredential = {
      parseRequestOptionsFromJSON: parseRequest,
    };
    Object.defineProperty(globalThis, 'navigator', {
      value: { credentials: { get: getMock } },
      configurable: true,
      writable: true,
    });

    const result = await authenticateWithPasskeyCredential({ rpId: 'localhost', challenge: 'xyz' });
    expect(parseRequest).toHaveBeenCalledWith({ rpId: 'localhost', challenge: 'xyz' });
    expect(getMock).toHaveBeenCalledWith({ publicKey: parsedOptions, signal: undefined });
    expect(result).toEqual({ id: 'cred-xyz', type: 'public-key' });
  });

  it('calls signalUnknownCredential progressively with server rpId and Base64URL credentialId', async () => {
    const signalMock = vi.fn().mockResolvedValue(undefined);
    (globalThis as Record<string, unknown>).PublicKeyCredential = {
      signalUnknownCredential: signalMock,
    };

    await signalUnknownCredentialSafe('clinic.example.com', 'base64url-cred-id');
    expect(signalMock).toHaveBeenCalledWith({
      rpId: 'clinic.example.com',
      credentialId: 'base64url-cred-id',
    });

    // Safely no-ops if rpId missing or API unsupported
    delete (globalThis as Record<string, unknown>).PublicKeyCredential;
    await expect(signalUnknownCredentialSafe('clinic.example.com', 'cred-1')).resolves.toBeUndefined();
  });

  it('formats rate-limit Retry-After, network, and CSRF errors cleanly and detects re-authentication errors', () => {
    const rateLimited = new ApiClientError(429, 'RATE_LIMITED', 'Too many requests', {
      details: { retryAfterSeconds: 45 },
    });
    expect(formatAuthError(rateLimited)).toContain('45 seconds');

    const reauthErr = new ApiClientError(403, 'FORBIDDEN', 'Recent re-authentication required');
    expect(isReauthRequiredError(reauthErr)).toBe(true);
    expect(isReauthRequiredError(rateLimited)).toBe(false);

    // Network errors never leak raw browser "Failed to fetch" messages
    expect(formatAuthError(new TypeError('Failed to fetch'))).toBe(NETWORK_ERROR_MESSAGE);
    expect(formatAuthError(new TypeError('Load failed'))).toBe(NETWORK_ERROR_MESSAGE);
    expect(
      formatAuthError(new TypeError('NetworkError when attempting to fetch resource.')),
    ).toBe(NETWORK_ERROR_MESSAGE);
    expect(formatAuthError(new ApiNetworkError())).toBe(NETWORK_ERROR_MESSAGE);
    expect(formatAuthError(new TypeError('Failed to fetch'))).not.toContain('Failed to fetch');

    // CSRF failures show the clear session-changed-in-another-tab message
    const csrfErr = new ApiClientError(403, 'FORBIDDEN', 'Invalid or missing CSRF token');
    expect(formatAuthError(csrfErr)).toBe(CSRF_SESSION_CHANGED_MESSAGE);
  });
});
