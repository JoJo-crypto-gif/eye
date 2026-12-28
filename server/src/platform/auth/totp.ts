import { generate, generateSecret, generateURI, verify } from 'otplib';

export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6 as const;
export const DEFAULT_TOTP_TOLERANCE_SECONDS = 30;

export type TotpVerificationResult =
  | { valid: true; timeStep: number; delta: number }
  | { valid: false };

export function generateTotpSecret(): string {
  // 20 random bytes (160 bits), base32-encoded
  return generateSecret({ length: 20 });
}

export function buildTotpUri(input: {
  issuer: string;
  email: string;
  secret: string;
}): string {
  return generateURI({
    strategy: 'totp',
    issuer: input.issuer,
    label: input.email,
    secret: input.secret,
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
  });
}

export async function generateTotpCode(input: {
  secret: string;
  nowMs?: number;
}): Promise<string> {
  const epochSeconds = Math.floor((input.nowMs ?? Date.now()) / 1000);
  return generate({
    strategy: 'totp',
    secret: input.secret,
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
    epoch: epochSeconds,
  });
}

/**
 * Verifies a 6-digit TOTP code with optional replay protection (`afterTimeStep`).
 * Rejects any code whose matched time step is `<= afterTimeStep`.
 */
export async function verifyTotpCode(input: {
  token: string;
  secret: string;
  afterTimeStep?: number | null;
  nowMs?: number;
  toleranceSeconds?: number;
}): Promise<TotpVerificationResult> {
  const cleaned = input.token.trim().replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleaned)) {
    return { valid: false };
  }

  const epochSeconds = Math.floor((input.nowMs ?? Date.now()) / 1000);
  const toleranceSeconds = input.toleranceSeconds ?? DEFAULT_TOTP_TOLERANCE_SECONDS;
  const currentStep = Math.floor(epochSeconds / TOTP_PERIOD_SECONDS);
  const futureSteps = Math.ceil(toleranceSeconds / TOTP_PERIOD_SECONDS);

  // If a previously accepted step is already at or beyond the latest allowed step in this window,
  // reject immediately rather than letting otplib's guardrail throw.
  if (
    input.afterTimeStep !== undefined &&
    input.afterTimeStep !== null &&
    input.afterTimeStep >= currentStep + futureSteps
  ) {
    return { valid: false };
  }

  const result = await verify({
    strategy: 'totp',
    secret: input.secret,
    token: cleaned,
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
    epoch: epochSeconds,
    epochTolerance: toleranceSeconds,
    ...(input.afterTimeStep !== undefined && input.afterTimeStep !== null
      ? { afterTimeStep: input.afterTimeStep }
      : {}),
  });

  if (!result.valid || !('timeStep' in result)) {
    return { valid: false };
  }

  return {
    valid: true,
    timeStep: result.timeStep,
    delta: result.delta,
  };
}
