import { logout } from '../../api/auth.js';
import { ApiClientError, clearCsrfToken } from '../../api/client.js';
import { formatAuthError } from './errors.js';

export type SignOutResult =
  | { signedOut: true }
  | { signedOut: false; errorMessage: string };

/**
 * Signs out strictly after the server confirms logout (200) or reports the session
 * is already gone (401). On any other failure (network error, 500, 403, 429), keeps
 * the user signed in and returns an error message so they know their session may still be active.
 */
export async function performSignOut(options?: {
  logoutFn?: () => Promise<unknown>;
}): Promise<SignOutResult> {
  const callLogout = options?.logoutFn ?? (() => logout());
  try {
    await callLogout();
    clearCsrfToken();
    return { signedOut: true };
  } catch (err: unknown) {
    if (err instanceof ApiClientError && err.status === 401) {
      clearCsrfToken();
      return { signedOut: true };
    }
    return {
      signedOut: false,
      errorMessage: formatAuthError(
        err,
        'Unable to sign out. Your session may still be active — please try again.',
      ),
    };
  }
}
