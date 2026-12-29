import {
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';

type NativePublicKeyCredentialCtor = {
  parseCreationOptionsFromJSON?: (
    options: Record<string, unknown>,
  ) => PublicKeyCredentialCreationOptions;
  parseRequestOptionsFromJSON?: (
    options: Record<string, unknown>,
  ) => PublicKeyCredentialRequestOptions;
  signalUnknownCredential?: (options: { rpId: string; credentialId: string }) => Promise<void>;
};

type SerializableCredential = Credential & {
  toJSON?: () => Record<string, unknown>;
};

function getPublicKeyCredentialCtor(): NativePublicKeyCredentialCtor | undefined {
  if (typeof globalThis === 'undefined' || !('PublicKeyCredential' in globalThis)) {
    return undefined;
  }
  return (globalThis as unknown as { PublicKeyCredential?: NativePublicKeyCredentialCtor })
    .PublicKeyCredential;
}

export function isWebAuthnSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.credentials !== 'undefined' &&
    typeof getPublicKeyCredentialCtor() !== 'undefined'
  );
}

export function extractRpIdFromOptions(options: Record<string, unknown>): string | null {
  if (typeof options.rpId === 'string' && options.rpId.length > 0) {
    return options.rpId;
  }
  if (typeof options.rp === 'object' && options.rp !== null && 'id' in options.rp) {
    const id = (options.rp as { id?: unknown }).id;
    if (typeof id === 'string' && id.length > 0) {
      return id;
    }
  }
  return null;
}

/**
 * Progressive enhancement: notifies the browser/passkey provider when a newly created
 * credential could not be verified on the server (or was unknown), using strictly the
 * server-provided `rpId` (never `window.location.hostname`).
 */
export async function signalUnknownCredentialSafe(
  rpId: string | null,
  credentialId: unknown,
): Promise<void> {
  if (!rpId || typeof credentialId !== 'string' || credentialId.length === 0) {
    return;
  }
  const ctor = getPublicKeyCredentialCtor();
  if (typeof ctor?.signalUnknownCredential !== 'function') {
    return;
  }
  try {
    await ctor.signalUnknownCredential({ rpId, credentialId });
  } catch {
    // Signal API is progressive enhancement; never break auth flows on signal errors.
  }
}

/**
 * Executes WebAuthn passkey creation using native browser JSON serialization APIs first
 * (`PublicKeyCredential.parseCreationOptionsFromJSON` + `navigator.credentials.create` + `.toJSON()`),
 * falling back to `@simplewebauthn/browser` on older browsers lacking the newly-available static methods.
 */
export async function createPasskeyCredential(
  optionsJson: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const ctor = getPublicKeyCredentialCtor();
  if (
    typeof navigator !== 'undefined' &&
    navigator.credentials &&
    typeof ctor?.parseCreationOptionsFromJSON === 'function'
  ) {
    const publicKey = ctor.parseCreationOptionsFromJSON(optionsJson);
    const credential = (await navigator.credentials.create({
      publicKey,
      signal,
    })) as SerializableCredential | null;

    if (!credential) {
      throw new Error('No credential was returned by the authenticator.');
    }
    if (typeof credential.toJSON === 'function') {
      return credential.toJSON();
    }
  }

  const fallback = await startRegistration({
    optionsJSON: optionsJson as unknown as PublicKeyCredentialCreationOptionsJSON,
  });
  return fallback as unknown as Record<string, unknown>;
}

/**
 * Executes WebAuthn passkey assertion using native browser JSON serialization APIs first
 * (`PublicKeyCredential.parseRequestOptionsFromJSON` + `navigator.credentials.get` + `.toJSON()`),
 * falling back to `@simplewebauthn/browser` on older browsers.
 */
export async function authenticateWithPasskeyCredential(
  optionsJson: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const ctor = getPublicKeyCredentialCtor();
  if (
    typeof navigator !== 'undefined' &&
    navigator.credentials &&
    typeof ctor?.parseRequestOptionsFromJSON === 'function'
  ) {
    const publicKey = ctor.parseRequestOptionsFromJSON(optionsJson);
    const credential = (await navigator.credentials.get({
      publicKey,
      signal,
    })) as SerializableCredential | null;

    if (!credential) {
      throw new Error('No assertion was returned by the authenticator.');
    }
    if (typeof credential.toJSON === 'function') {
      return credential.toJSON();
    }
  }

  const fallback = await startAuthentication({
    optionsJSON: optionsJson as unknown as PublicKeyCredentialRequestOptionsJSON,
  });
  return fallback as unknown as Record<string, unknown>;
}

export function formatWebAuthnError(error: unknown): string {
  if (error instanceof Error) {
    switch (error.name) {
      case 'NotAllowedError':
        return 'Passkey prompt was cancelled or timed out. You can try again.';
      case 'InvalidStateError':
        return 'This passkey is already registered for your account.';
      case 'SecurityError':
        return 'Passkeys require a secure origin (HTTPS or localhost) matching the configured domain.';
      case 'AbortError':
        return 'Passkey request was cancelled.';
      default:
        return error.message;
    }
  }
  return 'Passkey operation failed. Please try again.';
}
