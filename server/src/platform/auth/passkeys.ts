import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type CredentialDeviceType,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { and, eq, gt, isNull, lte } from 'drizzle-orm';
import type { AppConfig } from '../config/index.js';
import {
  webauthnChallenges,
  type DbExecutor,
  type PlatformDb,
  type UserPasskeyRow,
  type WebAuthnChallengePurpose,
} from '../db/index.js';

export const WEBAUTHN_CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes

export function extractChallengeFromClientDataJSON(
  clientDataJSON: string | undefined,
): string | null {
  if (!clientDataJSON || typeof clientDataJSON !== 'string') {
    return null;
  }
  try {
    const decoded = Buffer.from(clientDataJSON, 'base64url').toString('utf8');
    const parsed = JSON.parse(decoded) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'challenge' in parsed &&
      typeof (parsed as { challenge?: unknown }).challenge === 'string'
    ) {
      const challenge = (parsed as { challenge: string }).challenge;
      return challenge.length > 0 ? challenge : null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Removes expired WebAuthn challenges (`expires_at <= now`) using the `expires_at` index
 * so anonymous/abandoned options requests never accumulate unboundedly.
 */
export async function cleanupExpiredWebAuthnChallenges(
  db: PlatformDb,
  now: Date = new Date(),
  executor: DbExecutor = db,
): Promise<number> {
  const deleted = await executor
    .delete(webauthnChallenges)
    .where(lte(webauthnChallenges.expiresAt, now))
    .returning({ id: webauthnChallenges.id });
  return deleted.length;
}

export async function storeWebAuthnChallenge(
  db: PlatformDb,
  input: {
    userId: string | null;
    challenge: string;
    purpose: WebAuthnChallengePurpose;
    now: Date;
  },
  executor: DbExecutor = db,
): Promise<void> {
  await cleanupExpiredWebAuthnChallenges(db, input.now, executor);

  if (input.userId !== null) {
    await executor
      .update(webauthnChallenges)
      .set({ usedAt: input.now })
      .where(
        and(
          eq(webauthnChallenges.userId, input.userId),
          eq(webauthnChallenges.purpose, input.purpose),
          isNull(webauthnChallenges.usedAt),
        ),
      );
  }

  await executor.insert(webauthnChallenges).values({
    userId: input.userId,
    challenge: input.challenge,
    purpose: input.purpose,
    expiresAt: new Date(input.now.getTime() + WEBAUTHN_CHALLENGE_TTL_MS),
    createdAt: input.now,
  });
}

export async function claimWebAuthnChallenge(
  db: PlatformDb,
  input: {
    challenge: string;
    purpose: WebAuthnChallengePurpose;
    userId: string | null;
    now: Date;
  },
  executor: DbExecutor = db,
): Promise<{ id: string; challenge: string; userId: string | null } | null> {
  const userCondition =
    input.userId === null
      ? isNull(webauthnChallenges.userId)
      : eq(webauthnChallenges.userId, input.userId);

  const [claimed] = await executor
    .update(webauthnChallenges)
    .set({ usedAt: input.now })
    .where(
      and(
        eq(webauthnChallenges.challenge, input.challenge),
        eq(webauthnChallenges.purpose, input.purpose),
        isNull(webauthnChallenges.usedAt),
        gt(webauthnChallenges.expiresAt, input.now),
        userCondition,
      ),
    )
    .returning({
      id: webauthnChallenges.id,
      challenge: webauthnChallenges.challenge,
      userId: webauthnChallenges.userId,
    });

  return claimed ?? null;
}

export async function createPasskeyRegistrationOptions(input: {
  config: Pick<AppConfig, 'WEBAUTHN_RP_NAME' | 'WEBAUTHN_RP_ID'>;
  userId: string;
  email: string;
  existingCredentials: ReadonlyArray<{ credentialId: string; transports: string[] | null }>;
}) {
  return generateRegistrationOptions({
    rpName: input.config.WEBAUTHN_RP_NAME,
    rpID: input.config.WEBAUTHN_RP_ID,
    userName: input.email,
    userID: new Uint8Array(Buffer.from(input.userId, 'utf8')),
    attestationType: 'none',
    timeout: WEBAUTHN_CHALLENGE_TTL_MS,
    excludeCredentials: input.existingCredentials.map((cred) => ({
      id: cred.credentialId,
      ...(cred.transports ? { transports: cred.transports as AuthenticatorTransport[] } : {}),
    })),
    authenticatorSelection: {
      residentKey: 'required',
      requireResidentKey: true,
      userVerification: 'required',
    },
  });
}

export type VerifiedPasskeyRegistration = {
  credentialId: string;
  publicKeyBase64Url: string;
  counter: number;
  transports: string[] | null;
  deviceType: 'singleDevice' | 'multiDevice';
  backedUp: boolean;
};

export async function verifyPasskeyRegistration(input: {
  config: Pick<AppConfig, 'WEBAUTHN_RP_ID'>;
  expectedOrigins: readonly string[];
  expectedChallenge: string;
  response: RegistrationResponseJSON;
}): Promise<VerifiedPasskeyRegistration | null> {
  try {
    const verification = await verifyRegistrationResponse({
      response: input.response,
      expectedChallenge: input.expectedChallenge,
      expectedOrigin: [...input.expectedOrigins],
      expectedRPID: input.config.WEBAUTHN_RP_ID,
      requireUserPresence: true,
      requireUserVerification: true,
    });

    if (
      !verification.verified ||
      !verification.registrationInfo ||
      verification.registrationInfo.userVerified !== true
    ) {
      return null;
    }

    const { credential, credentialDeviceType, credentialBackedUp } =
      verification.registrationInfo;

    return {
      credentialId: credential.id,
      publicKeyBase64Url: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter,
      transports: credential.transports ?? null,
      deviceType: credentialDeviceType,
      backedUp: credentialBackedUp,
    };
  } catch {
    return null;
  }
}

export async function createPasskeyAuthenticationOptions(input: {
  config: Pick<AppConfig, 'WEBAUTHN_RP_ID'>;
  allowCredentials?: ReadonlyArray<{ credentialId: string; transports: string[] | null }>;
}) {
  return generateAuthenticationOptions({
    rpID: input.config.WEBAUTHN_RP_ID,
    timeout: WEBAUTHN_CHALLENGE_TTL_MS,
    userVerification: 'required',
    ...(input.allowCredentials
      ? {
          allowCredentials: input.allowCredentials.map((cred) => ({
            id: cred.credentialId,
            ...(cred.transports ? { transports: cred.transports as AuthenticatorTransport[] } : {}),
          })),
        }
      : {}),
  });
}

export type VerifiedPasskeyAssertion = {
  newCounter: number;
  deviceType: 'singleDevice' | 'multiDevice';
  backedUp: boolean;
};

export async function verifyPasskeyAssertion(input: {
  config: Pick<AppConfig, 'WEBAUTHN_RP_ID'>;
  expectedOrigins: readonly string[];
  expectedChallenge: string;
  response: AuthenticationResponseJSON;
  storedPasskey: Pick<UserPasskeyRow, 'credentialId' | 'publicKey' | 'counter' | 'transports'>;
}): Promise<VerifiedPasskeyAssertion | null> {
  try {
    const publicKeyBytes = new Uint8Array(Buffer.from(input.storedPasskey.publicKey, 'base64url'));

    const verification = await verifyAuthenticationResponse({
      response: input.response,
      expectedChallenge: input.expectedChallenge,
      expectedOrigin: [...input.expectedOrigins],
      expectedRPID: input.config.WEBAUTHN_RP_ID,
      requireUserVerification: true,
      credential: {
        id: input.storedPasskey.credentialId,
        publicKey: publicKeyBytes,
        counter: input.storedPasskey.counter,
        ...(input.storedPasskey.transports
          ? { transports: input.storedPasskey.transports as AuthenticatorTransport[] }
          : {}),
      },
    });

    if (
      !verification.verified ||
      verification.authenticationInfo.userVerified !== true
    ) {
      return null;
    }

    const { newCounter, credentialDeviceType, credentialBackedUp } =
      verification.authenticationInfo;

    // Defense in depth: reject non-increasing signature counters when the authenticator tracks counters.
    if (input.storedPasskey.counter > 0 && newCounter <= input.storedPasskey.counter) {
      return null;
    }

    return {
      newCounter,
      deviceType: credentialDeviceType,
      backedUp: credentialBackedUp,
    };
  } catch {
    return null;
  }
}

export type { CredentialDeviceType };
