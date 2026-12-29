import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { createAuditService, type AuditService } from '../audit/index.js';
import { parseConfig } from '../config/index.js';
import {
  createDatabase,
  sessions,
  userPasskeys,
  userRecoveryCodes,
  users,
  userTotp,
  webauthnChallenges,
  type PlatformDb,
} from '../db/index.js';
import * as platformSchema from '../db/schema/index.js';

const emailSchema = z.string().trim().toLowerCase().email('A valid user email is required');
const reasonSchema = z
  .string()
  .trim()
  .min(1, 'Reason must not be empty')
  .max(500, 'Reason must be 500 characters or fewer');

export type ParsedResetMfaArgs = {
  email?: string;
  reason?: string;
};

/**
 * Parses CLI arguments for `cli:reset-mfa`.
 * Supported options: `--email <address>` and optional `--reason <text>`.
 */
export function parseResetMfaArgs(argv: readonly string[]): ParsedResetMfaArgs {
  let email: string | undefined;
  let reason: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;

    if (arg === '--email') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--email requires a value');
      }
      email = next;
      i += 1;
      continue;
    }

    if (arg.startsWith('--email=')) {
      const value = arg.slice('--email='.length);
      if (value.trim().length === 0) {
        throw new Error('--email requires a value');
      }
      email = value;
      continue;
    }

    if (arg === '--reason') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--reason requires a value');
      }
      reason = next;
      i += 1;
      continue;
    }

    if (arg.startsWith('--reason=')) {
      const value = arg.slice('--reason='.length);
      if (value.trim().length === 0) {
        throw new Error('--reason requires a value');
      }
      reason = value;
      continue;
    }

    throw new Error(
      `Unknown argument: "${arg}". Supported options: --email <address> [--reason <text>]`,
    );
  }

  return { email, reason };
}

export type OperatorResetMfaInput = {
  email: string;
  reason?: string;
};

export type OperatorResetMfaResult = {
  userId: string;
  email: string;
  deletedTotp: number;
  deletedPasskeys: number;
  clearedBackupCodes: number;
  deletedChallenges: number;
  deletedSessions: number;
};

/**
 * Server-operator MFA reset (recovery path when an Admin or sole Admin loses MFA).
 * Removes all TOTP secrets, passkeys, recovery codes, pending WebAuthn challenges,
 * and active sessions for the user, and records an append-only audit entry.
 */
export async function operatorResetUserMfa(
  db: PlatformDb,
  auditService: AuditService,
  input: OperatorResetMfaInput,
): Promise<OperatorResetMfaResult> {
  const email = emailSchema.parse(input.email);
  const trimmedReason = input.reason?.trim();
  const reason = trimmedReason && trimmedReason.length > 0 ? reasonSchema.parse(trimmedReason) : undefined;

  return db.transaction(async (tx) => {
    const [targetUser] = await tx
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(sql`lower(${users.email}) = ${email}`)
      .for('update');

    if (!targetUser) {
      throw new Error(`No user found with email "${email}".`);
    }

    const deletedTotp = await tx
      .delete(userTotp)
      .where(eq(userTotp.userId, targetUser.id))
      .returning({ userId: userTotp.userId });

    const deletedPasskeys = await tx
      .delete(userPasskeys)
      .where(eq(userPasskeys.userId, targetUser.id))
      .returning({ id: userPasskeys.id });

    const deletedRecoveryCodes = await tx
      .delete(userRecoveryCodes)
      .where(eq(userRecoveryCodes.userId, targetUser.id))
      .returning({ id: userRecoveryCodes.id });

    const deletedChallenges = await tx
      .delete(webauthnChallenges)
      .where(eq(webauthnChallenges.userId, targetUser.id))
      .returning({ id: webauthnChallenges.id });

    const removedSessions = await tx
      .delete(sessions)
      .where(eq(sessions.userId, targetUser.id))
      .returning({ id: sessions.id });

    await auditService.record(
      {
        actorUserId: null,
        branchId: null,
        action: 'auth.mfa.operator_reset',
        targetType: 'user',
        targetId: targetUser.id,
        outcome: 'success',
        metadata: {
          targetEmail: targetUser.email,
          channel: 'cli',
          deletedTotp: deletedTotp.length,
          deletedPasskeys: deletedPasskeys.length,
          clearedBackupCodes: deletedRecoveryCodes.length,
          deletedChallenges: deletedChallenges.length,
          deletedSessions: removedSessions.length,
          ...(reason ? { reason } : {}),
        },
      },
      tx,
    );

    return {
      userId: targetUser.id,
      email: targetUser.email,
      deletedTotp: deletedTotp.length,
      deletedPasskeys: deletedPasskeys.length,
      clearedBackupCodes: deletedRecoveryCodes.length,
      deletedChallenges: deletedChallenges.length,
      deletedSessions: removedSessions.length,
    };
  });
}

function promptLine(promptText: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    rl.question(promptText, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
    rl.on('error', reject);
  });
}

async function runCli(): Promise<void> {
  const args = parseResetMfaArgs(process.argv.slice(2));
  const email = args.email ?? (await promptLine('User email to reset MFA for: '));
  let reason = args.reason;
  if (reason === undefined && process.stdin.isTTY) {
    const enteredReason = await promptLine('Reason (optional, recorded in audit log): ');
    if (enteredReason.length > 0) {
      reason = enteredReason;
    }
  }

  const config = parseConfig(process.env);
  const database = createDatabase(config, platformSchema);
  try {
    const auditService = createAuditService(database.db);
    const result = await operatorResetUserMfa(database.db, auditService, { email, reason });
    console.log(
      `Reset MFA for ${result.email} (id=${result.userId}): removed ${result.deletedTotp} TOTP, ${result.deletedPasskeys} passkey(s), ${result.clearedBackupCodes} recovery code(s), and ended ${result.deletedSessions} session(s).`,
    );
  } finally {
    await database.close();
  }
}

const __filename = fileURLToPath(import.meta.url);
const isDirectRun =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  runCli().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
