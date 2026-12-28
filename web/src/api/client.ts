import {
  apiErrorEnvelopeSchema,
  healthResponseSchema,
  type ErrorCode,
  type HealthResponse,
} from '@eye-clinic/shared';

export type ResponseParser<TResponse> = {
  parse(input: unknown): TResponse;
};

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details?: unknown;
  readonly requestId?: string;

  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    options?: { details?: unknown; requestId?: string },
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = options?.details;
    this.requestId = options?.requestId;
  }
}

export type ApiRequestOptions<TResponse> = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  schema: ResponseParser<TResponse>;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
};

const API_BASE = '/api/v1';

export async function apiRequest<TResponse>(
  path: string,
  options: ApiRequestOptions<TResponse>,
): Promise<TResponse> {
  const fetchFn = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  let serializedBody: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    serializedBody = JSON.stringify(options.body);
  }

  const response = await fetchFn(`${API_BASE}${path}`, {
    method: options.method ?? 'GET',
    credentials: 'include',
    headers,
    body: serializedBody,
    signal: options.signal,
  });

  const text = await response.text();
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
      throw new ApiClientError(
        response.status,
        parsedError.data.error.code,
        parsedError.data.error.message,
        {
          details: parsedError.data.error.details,
          requestId: parsedError.data.error.requestId,
        },
      );
    }
    throw new ApiClientError(
      response.status,
      'INTERNAL_ERROR',
      `Request failed with status ${response.status}`,
    );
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
