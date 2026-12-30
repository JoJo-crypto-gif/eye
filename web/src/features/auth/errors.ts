import {
  ApiClientError,
  CSRF_SESSION_CHANGED_MESSAGE,
  isCsrfError,
  isNetworkError,
  NETWORK_ERROR_MESSAGE,
} from '../../api/client.js';

export function formatAuthError(
  error: unknown,
  fallback = 'Something went wrong. Please try again.',
): string {
  if (isCsrfError(error)) {
    return CSRF_SESSION_CHANGED_MESSAGE;
  }
  if (isNetworkError(error)) {
    return NETWORK_ERROR_MESSAGE;
  }
  if (error instanceof ApiClientError) {
    if (error.code === 'RATE_LIMITED') {
      const details = error.details as { retryAfterSeconds?: unknown } | undefined;
      if (details && typeof details.retryAfterSeconds === 'number' && details.retryAfterSeconds > 0) {
        const seconds = Math.ceil(details.retryAfterSeconds);
        return `Too many attempts. Please wait ${seconds} second${seconds === 1 ? '' : 's'} and try again.`;
      }
      return 'Too many attempts. Please wait a moment and try again.';
    }
    return error.message;
  }
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }
  return fallback;
}

export function isReauthRequiredError(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    error.status === 403 &&
    error.message.toLowerCase().includes('re-authentication')
  );
}
