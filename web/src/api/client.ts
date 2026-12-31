import {
  apiErrorEnvelopeSchema,
  healthResponseSchema,
  type ErrorCode,
  type HealthResponse,
} from '@eye-clinic/shared';

export const CSRF_HEADER_NAME = 'X-CSRF-Token';

export const CSRF_SESSION_CHANGED_MESSAGE =
  'Your session changed in another tab. Please review the updated session state and try again if still needed.';

export const SESSION_EXPIRED_MESSAGE = 'Your session has ended. Please sign in again.';

export const NETWORK_ERROR_MESSAGE =
  'Unable to reach the clinic server. Check your network connection and try again.';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const NETWORK_ERROR_PATTERNS = [
  'failed to fetch',
  'networkerror',
  'load failed',
  'fetch failed',
  'network request failed',
];

/**
 * In-memory CSRF token store.
 * Security rule (AGENTS.md): NEVER persist session or CSRF tokens in localStorage or sessionStorage.
 */
let inMemoryCsrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  inMemoryCsrfToken = token && token.trim().length > 0 ? token.trim() : null;
}

export function getCsrfToken(): string | null {
  return inMemoryCsrfToken;
}

export function clearCsrfToken(): void {
  inMemoryCsrfToken = null;
}

export type ResponseParser<TResponse> = {
  parse(input: unknown): TResponse;
};

export class ApiNetworkError extends Error {
  constructor(message = NETWORK_ERROR_MESSAGE, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ApiNetworkError';
  }
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details?: unknown;
  readonly requestId?: string;
  readonly isCsrfFailure: boolean;

  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    options?: { details?: unknown; requestId?: string; isCsrfFailure?: boolean },
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = options?.details;
    this.requestId = options?.requestId;
    this.isCsrfFailure = options?.isCsrfFailure ?? false;
  }
}

export function isCsrfError(error: unknown): boolean {
  if (!(error instanceof ApiClientError)) return false;
  return (
    error.isCsrfFailure ||
    (error.status === 403 &&
      error.code === 'FORBIDDEN' &&
      error.message.toLowerCase().includes('csrf'))
  );
}

export function isNetworkError(error: unknown): boolean {
  if (error instanceof ApiNetworkError) return true;
  if (!(error instanceof Error)) return false;
  if (error.name === 'AbortError' || error instanceof ApiClientError) return false;
  const lower = error.message.toLowerCase();
  return NETWORK_ERROR_PATTERNS.some((pattern) => lower.includes(pattern));
}

export type CsrfFailureListener = (error: ApiClientError) => void;
export type UnauthorizedListener = (error: ApiClientError) => void;

const csrfFailureListeners = new Set<CsrfFailureListener>();
const unauthorizedListeners = new Set<UnauthorizedListener>();

/**
 * Registers an in-memory listener notified whenever a state-changing request fails
 * CSRF validation so the app can reload `/auth/me` without retrying the failed action.
 */
export function onCsrfFailure(listener: CsrfFailureListener): () => void {
  csrfFailureListeners.add(listener);
  return () => {
    csrfFailureListeners.delete(listener);
  };
}

/**
 * Registers an in-memory listener notified whenever a request fails with 401
 * because the server session is no longer valid (expired, revoked, or signed out).
 */
export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

export type ApiRequestOptions<TResponse> = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Optional raw binary body (e.g. image uploads) paired with `contentType`. */
  rawBody?: Blob | ArrayBuffer | Uint8Array;
  contentType?: string;
  schema: ResponseParser<TResponse>;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  /**
   * Suppress firing `onUnauthorized` (e.g. anonymous login, `/auth/me`, or explicit logout).
   */
  suppressSessionExpired?: boolean;
  /**
   * Marks endpoints where 401 can mean either an invalid credential/code OR a missing/expired
   * session; only fires `onUnauthorized` when the server indicates the session itself is gone
   * (`"Authentication required"`).
   */
  credentialCheck401?: boolean;
};

const API_BASE = '/api/v1';

export async function apiRequest<TResponse>(
  path: string,
  options: ApiRequestOptions<TResponse>,
): Promise<TResponse> {
  const fetchFn = options.fetchImpl ?? fetch;
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (STATE_CHANGING_METHODS.has(method) && inMemoryCsrfToken !== null) {
    headers[CSRF_HEADER_NAME] = inMemoryCsrfToken;
  }

  let serializedBody: BodyInit | undefined;
  if (options.rawBody !== undefined) {
    if (options.contentType) {
      headers['Content-Type'] = options.contentType;
    }
    serializedBody =
      options.rawBody instanceof Uint8Array
        ? new Blob([options.rawBody.buffer as ArrayBuffer], {
            type: options.contentType ?? 'application/octet-stream',
          })
        : options.rawBody;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    serializedBody = JSON.stringify(options.body);
  }

  let response: Response;
  let text: string;
  try {
    response = await fetchFn(`${API_BASE}${path}`, {
      method,
      credentials: 'include',
      headers,
      body: serializedBody,
      signal: options.signal,
    });
    text = await response.text();
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiNetworkError(NETWORK_ERROR_MESSAGE, { cause: error });
  }

  let json: unknown = undefined;
  if (text.length > 0) {
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
  }

  if (!response.ok) {
    const parsedError = apiErrorEnvelopeSchema.safeParse(json);
    if (parsedError.success) {
      const serverMessage = parsedError.data.error.message;
      const csrfFailure =
        response.status === 403 &&
        parsedError.data.error.code === 'FORBIDDEN' &&
        serverMessage.toLowerCase().includes('csrf');

      const apiError = new ApiClientError(
        response.status,
        parsedError.data.error.code,
        csrfFailure ? CSRF_SESSION_CHANGED_MESSAGE : serverMessage,
        {
          details: parsedError.data.error.details,
          requestId: parsedError.data.error.requestId,
          isCsrfFailure: csrfFailure,
        },
      );

      if (csrfFailure) {
        // Never retry the failed action automatically. Drop the stale token and let
        // subscribers reload `/auth/me` so the user sees the updated session state.
        clearCsrfToken();
        for (const listener of csrfFailureListeners) {
          listener(apiError);
        }
      } else if (response.status === 401 && !options.suppressSessionExpired) {
        const isSessionGone =
          !options.credentialCheck401 ||
          serverMessage.trim().toLowerCase() === 'authentication required';
        if (isSessionGone) {
          clearCsrfToken();
          for (const listener of unauthorizedListeners) {
            listener(apiError);
          }
        }
      }

      throw apiError;
    }

    const fallbackError = new ApiClientError(
      response.status,
      response.status === 401 ? 'UNAUTHORIZED' : 'INTERNAL_ERROR',
      `Request failed with status ${response.status}`,
    );
    if (
      response.status === 401 &&
      !options.suppressSessionExpired &&
      !options.credentialCheck401
    ) {
      clearCsrfToken();
      for (const listener of unauthorizedListeners) {
        listener(fallbackError);
      }
    }
    throw fallbackError;
  }

  return options.schema.parse(json);
}

export function fetchHealth(options?: {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<HealthResponse> {
  return apiRequest('/health', {
    method: 'GET',
    schema: healthResponseSchema,
    signal: options?.signal,
    fetchImpl: options?.fetchImpl,
  });
}
