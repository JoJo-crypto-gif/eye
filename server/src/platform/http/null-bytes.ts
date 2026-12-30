import type { preValidationHookHandler } from 'fastify';
import { AppError } from './errors.js';

/**
 * Recursively checks any parsed text input (strings, arrays, and plain objects —
 * including object keys) for NUL (`\u0000`) characters using an explicit stack so
 * arbitrarily nested payloads cannot overflow the call stack.
 */
export function containsNullCharacter(value: unknown): boolean {
  if (typeof value === 'string') {
    return value.includes('\u0000');
  }
  if (value === null || typeof value !== 'object') {
    return false;
  }

  const stack: unknown[] = [value];
  const visited = new WeakSet<object>();

  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current === 'string') {
      if (current.includes('\u0000')) {
        return true;
      }
      continue;
    }

    if (current === null || typeof current !== 'object') {
      continue;
    }

    // Skip binary buffers if binary endpoints are added in the future.
    if (ArrayBuffer.isView(current) || current instanceof ArrayBuffer) {
      continue;
    }

    if (visited.has(current)) {
      continue;
    }
    visited.add(current);

    if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i += 1) {
        stack.push(current[i]);
      }
      continue;
    }

    for (const [key, entryValue] of Object.entries(current as Record<string, unknown>)) {
      if (key.includes('\u0000')) {
        return true;
      }
      stack.push(entryValue);
    }
  }

  return false;
}

/**
 * Central Fastify `preValidation` hook that rejects NUL (`\u0000`) characters in
 * path parameters, query parameters, and request bodies with `400 VALIDATION_ERROR`
 * across every route before schema validation or PostgreSQL queries run.
 */
export function createNullBytePreHandler(): preValidationHookHandler {
  return async (request) => {
    if (
      containsNullCharacter(request.params) ||
      containsNullCharacter(request.query) ||
      containsNullCharacter(request.body)
    ) {
      throw AppError.validation('Input must not contain null characters');
    }
  };
}
