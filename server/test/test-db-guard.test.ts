import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { assertTestDatabaseUrl } from '../src/platform/db/index.js';
import { resolveMigrationDatabaseUrl } from '../src/platform/db/migrate.js';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '../..');

describe('database safety guards & local hardening', () => {
  it('accepts PostgreSQL URLs whose database name ends with _test', () => {
    expect(
      assertTestDatabaseUrl('postgres://eye_clinic_app:pw@127.0.0.1:5433/eye_clinic_test'),
    ).toBe('postgres://eye_clinic_app:pw@127.0.0.1:5433/eye_clinic_test');

    expect(
      assertTestDatabaseUrl('postgresql://eye_clinic:pw@127.0.0.1:5433/my_clinic_test?sslmode=disable'),
    ).toContain('my_clinic_test');
  });

  it('refuses any database URL whose name does not end with _test', () => {
    expect(() =>
      assertTestDatabaseUrl('postgres://eye_clinic:pw@127.0.0.1:5433/eye_clinic'),
    ).toThrow(/must end with "_test"/);

    expect(() =>
      assertTestDatabaseUrl('postgres://eye_clinic:pw@127.0.0.1:5433/eye_clinic_prod'),
    ).toThrow(/must end with "_test"/);

    expect(() =>
      assertTestDatabaseUrl('postgres://eye_clinic:pw@127.0.0.1:5433/test'),
    ).toThrow(/must end with "_test"/);

    expect(() =>
      assertTestDatabaseUrl('postgres://eye_clinic:pw@127.0.0.1:5433/eye_clinic_test2'),
    ).toThrow(/must end with "_test"/);

    expect(() => assertTestDatabaseUrl('postgres://eye_clinic:pw@127.0.0.1:5433/')).toThrow(
      /must end with "_test"/,
    );

    expect(() => assertTestDatabaseUrl('mysql://user:pw@127.0.0.1:3306/eye_clinic_test')).toThrow(
      /postgres/,
    );

    expect(() => assertTestDatabaseUrl(undefined)).toThrow(/required/);
    expect(() => assertTestDatabaseUrl('not-a-url')).toThrow(/valid URL/);
  });

  it('requires MIGRATION_DATABASE_URL (owner role) to run migrations', () => {
    expect(() => resolveMigrationDatabaseUrl({})).toThrow(/MIGRATION_DATABASE_URL/);
    expect(
      resolveMigrationDatabaseUrl({
        MIGRATION_DATABASE_URL: 'postgres://eye_clinic:dev@127.0.0.1:5433/eye_clinic',
      }),
    ).toBe('postgres://eye_clinic:dev@127.0.0.1:5433/eye_clinic');
  });

  it('binds Docker Compose PostgreSQL exclusively to 127.0.0.1', () => {
    const composeContent = fs.readFileSync(path.join(repoRoot, 'docker-compose.yml'), 'utf8');
    expect(composeContent).toMatch(/127\.0\.0\.1:\$\{POSTGRES_PORT:-5433\}:5432/);
    expect(composeContent).not.toMatch(/0\.0\.0\.0:543/);
  });

  it('declares zod directly in server dependencies (not relying on workspace hoisting)', () => {
    const serverPkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'server/package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string> };
    expect(serverPkg.dependencies?.zod).toBeDefined();
  });

  it('enforces LF line endings for shell scripts via .gitattributes and init-db.sh', () => {
    const gitattributes = fs.readFileSync(path.join(repoRoot, '.gitattributes'), 'utf8');
    expect(gitattributes).toContain('*.sh text eol=lf');

    const initScriptBytes = fs.readFileSync(path.join(repoRoot, 'docker/postgres/init-db.sh'));
    expect(initScriptBytes.includes(0x0d)).toBe(false);
  });
});
