import { z } from 'zod';

export const errorCodeSchema = z.enum([
  'VALIDATION_ERROR',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
]);

export type ErrorCode = z.infer<typeof errorCodeSchema>;

export const apiErrorBodySchema = z.object({
  code: errorCodeSchema,
  message: z.string().min(1),
  details: z.unknown().optional(),
  requestId: z.string().optional(),
});

export const apiErrorEnvelopeSchema = z.object({
  error: apiErrorBodySchema,
});

export type ApiErrorBody = z.infer<typeof apiErrorBodySchema>;
export type ApiErrorEnvelope = z.infer<typeof apiErrorEnvelopeSchema>;
