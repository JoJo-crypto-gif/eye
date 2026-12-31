import type { ErrorCode } from '@eye-clinic/shared';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
} from 'fastify-type-provider-zod';

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: ErrorCode;
  readonly details?: unknown;

  constructor(statusCode: number, code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }

  static validation(message: string, details?: unknown): AppError {
    return new AppError(400, 'VALIDATION_ERROR', message, details);
  }

  static unauthorized(message = 'Authentication required'): AppError {
    return new AppError(401, 'UNAUTHORIZED', message);
  }

  static forbidden(message = 'You do not have permission to perform this action'): AppError {
    return new AppError(403, 'FORBIDDEN', message);
  }

  static notFound(message = 'Resource not found'): AppError {
    return new AppError(404, 'NOT_FOUND', message);
  }

  static conflict(message: string): AppError {
    return new AppError(409, 'CONFLICT', message);
  }

  static payloadTooLarge(message = 'Uploaded payload exceeds the maximum allowed size'): AppError {
    return new AppError(413, 'VALIDATION_ERROR', message);
  }

  static unsupportedMediaType(message = 'Unsupported media type'): AppError {
    return new AppError(415, 'VALIDATION_ERROR', message);
  }

  static rateLimited(
    message = 'Too many requests. Please try again later.',
    details?: { retryAfterSeconds?: number },
  ): AppError {
    return new AppError(429, 'RATE_LIMITED', message, details);
  }
}

export function registerErrorHandlers(app: FastifyInstance): void {
  app.setNotFoundHandler((request: FastifyRequest, reply: FastifyReply) => {
    return reply.status(404).send({
      error: {
        code: 'NOT_FOUND' satisfies ErrorCode,
        message: `Route ${request.method} ${request.url} not found`,
        requestId: request.id,
      },
    });
  });

  app.setErrorHandler((error: FastifyError | Error, request: FastifyRequest, reply: FastifyReply) => {
    if (error instanceof AppError) {
      if (
        error.code === 'RATE_LIMITED' &&
        error.details !== null &&
        typeof error.details === 'object' &&
        'retryAfterSeconds' in error.details &&
        typeof (error.details as { retryAfterSeconds?: unknown }).retryAfterSeconds === 'number'
      ) {
        reply.header(
          'Retry-After',
          String((error.details as { retryAfterSeconds: number }).retryAfterSeconds),
        );
      }
      return reply.status(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details !== undefined ? { details: error.details } : {}),
          requestId: request.id,
        },
      });
    }

    if (hasZodFastifySchemaValidationErrors(error)) {
      const details = error.validation.map((issue) => ({
        path: issue.instancePath,
        message: issue.message,
      }));
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_ERROR' satisfies ErrorCode,
          message: 'Request validation failed',
          details,
          requestId: request.id,
        },
      });
    }

    if (isResponseSerializationError(error)) {
      request.log.error({ err: error }, 'Response serialization error');
      return reply.status(500).send({
        error: {
          code: 'INTERNAL_ERROR' satisfies ErrorCode,
          message: 'An unexpected error occurred',
          requestId: request.id,
        },
      });
    }

    const statusCode =
      'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;

    if (statusCode >= 500) {
      request.log.error({ err: error }, 'Unhandled server error');
      return reply.status(500).send({
        error: {
          code: 'INTERNAL_ERROR' satisfies ErrorCode,
          message: 'An unexpected error occurred',
          requestId: request.id,
        },
      });
    }

    const code: ErrorCode =
      statusCode === 400 || statusCode === 413 || statusCode === 415
        ? 'VALIDATION_ERROR'
        : statusCode === 401
          ? 'UNAUTHORIZED'
          : statusCode === 403
            ? 'FORBIDDEN'
            : statusCode === 404
              ? 'NOT_FOUND'
              : statusCode === 409
                ? 'CONFLICT'
                : statusCode === 429
                  ? 'RATE_LIMITED'
                  : 'INTERNAL_ERROR';

    return reply.status(statusCode).send({
      error: {
        code,
        message: error.message,
        requestId: request.id,
      },
    });
  });
}
