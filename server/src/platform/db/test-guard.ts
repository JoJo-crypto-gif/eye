/**
 * Safety guard ensuring automated tests never run against a non-test database.
 */
export function assertTestDatabaseUrl(
  connectionString: string | undefined,
  envVarName = 'TEST_DATABASE_URL',
): string {
  if (!connectionString || connectionString.trim().length === 0) {
    throw new Error(`${envVarName} is required for database tests`);
  }

  let parsed: URL;
  try {
    parsed = new URL(connectionString);
  } catch {
    throw new Error(`${envVarName} is not a valid URL`);
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(
      `${envVarName} must use a postgres:// or postgresql:// protocol (received "${parsed.protocol}")`,
    );
  }

  const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  if (dbName.length === 0 || !dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run tests against database "${dbName || '<empty>'}" (${envVarName}): test database name must end with "_test"`,
    );
  }

  return connectionString;
}
