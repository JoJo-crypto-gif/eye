import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { ADMIN_ROLE_SLUG, HR_PERMISSIONS, PLATFORM_PERMISSIONS } from '@eye-clinic/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { createAuditService, type AuditService } from '../audit/index.js';
import { parseConfig } from '../config/index.js';
import {
  createDatabase,
  rolePermissions,
  roles,
  userRoles,
  users,
  type PlatformDb,
} from '../db/index.js';
import * as platformSchema from '../db/schema/index.js';
import { assertValidPasswordPolicy, hashPassword } from './crypto.js';

const ALL_ADMIN_PERMISSIONS = [
  ...Object.values(PLATFORM_PERMISSIONS),
  ...Object.values(HR_PERMISSIONS),
] as const;

const emailSchema = z.string().trim().toLowerCase().email('A valid admin email is required');

export type ParsedCreateAdminArgs = {
  email?: string;
};

/**
 * Parses CLI arguments for `cli:create-admin`.
 * Explicitly refuses any password argument so passwords never appear in shell history or process listings.
 */
export function parseCreateAdminArgs(argv: readonly string[]): ParsedCreateAdminArgs {
  let email: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const lower = arg.toLowerCase();

    if (
      lower === '--password' ||
      lower === '-p' ||
      lower.startsWith('--password=') ||
      lower.startsWith('-p=')
    ) {
      throw new Error(
        'Passing a password as a CLI argument is forbidden. Run create-admin interactively to enter a hidden password.',
      );
    }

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
      email = arg.slice('--email='.length);
      continue;
    }

    throw new Error(`Unknown argument: "${arg}". Supported option: --email <address>`);
  }

  return { email };
}

export type BootstrapAdminInput = {
  email: string;
  password: string;
};

export type BootstrapAdminResult = {
  userId: string;
  email: string;
  roleId: string;
};

/**
 * Creates the system `admin` role (if missing), seeds all core permissions, and creates
 * the first global Admin user. Refuses to run if an active global Admin already exists.
 */
export async function bootstrapFirstAdmin(
  db: PlatformDb,
  auditService: AuditService,
  input: BootstrapAdminInput,
): Promise<BootstrapAdminResult> {
  const email = emailSchema.parse(input.email);
  assertValidPasswordPolicy(input.password);
  const passwordHash = await hashPassword(input.password);

  return db.transaction(async (tx) => {
    // Ensure system `admin` role exists (require_mfa off by default per AGENTS.md)
    await tx
      .insert(roles)
      .values({
        slug: ADMIN_ROLE_SLUG,
        name: 'Administrator',
        description: 'System administrator with full access across all branches',
        isSystem: true,
        requireMfa: false,
      })
      .onConflictDoNothing({ target: roles.slug });

    const [adminRole] = await tx
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.slug, ADMIN_ROLE_SLUG))
      .for('update');

    if (!adminRole) {
      throw new Error('Failed to load system admin role');
    }

    // Seed all current platform + HR permissions onto the system admin role
    await tx
      .insert(rolePermissions)
      .values(
        ALL_ADMIN_PERMISSIONS.map((permission) => ({
          roleId: adminRole.id,
          permission,
        })),
      )
      .onConflictDoNothing();

    // Refuse if an active global Admin already exists
    const existingActiveAdmins = await tx
      .select({ userId: users.id })
      .from(users)
      .innerJoin(userRoles, eq(userRoles.userId, users.id))
      .where(
        and(
          eq(users.isActive, true),
          eq(userRoles.roleId, adminRole.id),
          isNull(userRoles.branchId),
        ),
      )
      .limit(1);

    if (existingActiveAdmins.length > 0) {
      throw new Error('An active global Admin already exists; bootstrap refused.');
    }

    const existingEmail = await tx
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = ${email}`)
      .limit(1);

    if (existingEmail.length > 0) {
      throw new Error(`A user with email "${email}" already exists.`);
    }

    const [createdUser] = await tx
      .insert(users)
      .values({
        email,
        passwordHash,
        isActive: true,
      })
      .returning({ id: users.id, email: users.email });

    if (!createdUser) {
      throw new Error('Failed to create first Admin user');
    }

    await tx.insert(userRoles).values({
      userId: createdUser.id,
      roleId: adminRole.id,
      branchId: null,
      assignedBy: null,
    });

    await auditService.record(
      {
        actorUserId: null,
        branchId: null,
        action: 'auth.admin.bootstrapped',
        targetType: 'user',
        targetId: createdUser.id,
        outcome: 'success',
        metadata: {
          email: createdUser.email,
          roleSlug: ADMIN_ROLE_SLUG,
        },
      },
      tx,
    );

    return {
      userId: createdUser.id,
      email: createdUser.email,
      roleId: adminRole.id,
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

function promptHiddenPassword(promptText: string): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(
        new Error(
          'Interactive TTY is required to enter a hidden password. Never pass passwords as arguments.',
        ),
      );
      return;
    }

    process.stdout.write(promptText);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let value = '';
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener('data', onData);
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener('data', onData);
          process.stdout.write('\n');
          reject(new Error('Aborted by user'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    };

    stdin.on('data', onData);
  });
}

async function runCli(): Promise<void> {
  const args = parseCreateAdminArgs(process.argv.slice(2));
  const email = args.email ?? (await promptLine('Admin email: '));
  const password = await promptHiddenPassword('Admin password (min 12 chars, hidden): ');
  const confirm = await promptHiddenPassword('Confirm admin password (hidden): ');

  if (password !== confirm) {
    throw new Error('Passwords do not match.');
  }

  const config = parseConfig(process.env);
  const database = createDatabase(config, platformSchema);
  try {
    const auditService = createAuditService(database.db);
    const created = await bootstrapFirstAdmin(database.db, auditService, { email, password });
    console.log(`Created first global Admin (${created.email}, id=${created.userId}).`);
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
