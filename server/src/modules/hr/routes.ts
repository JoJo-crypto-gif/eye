import {
  createStaffLoginRequestSchema,
  createStaffRequestSchema,
  createStaffResponseSchema,
  deactivateStaffRequestSchema,
  deactivateStaffResponseSchema,
  deleteStaffPhotoResponseSchema,
  HR_PERMISSIONS,
  PLATFORM_PERMISSIONS,
  reactivateStaffRequestSchema,
  reactivateStaffResponseSchema,
  resetStaffLoginRequestSchema,
  resetStaffLoginResponseSchema,
  STAFF_PHOTO_ALLOWED_MIME_TYPES,
  STAFF_PHOTO_MAX_UPLOAD_BYTES,
  staffDetailSchema,
  staffListQuerySchema,
  staffListResponseSchema,
  staffLoginInviteResponseSchema,
  staffPhotoMetadataSchema,
  updateStaffRequestSchema,
} from '@eye-clinic/shared';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  requireAuthenticated,
  requireFreshReauthentication,
  requireGlobalAdmin,
  requirePermission,
} from '../../platform/auth/guards.js';
import { AppError } from '../../platform/http/errors.js';
import type { StaffService } from './staff-service.js';

const staffIdParamsSchema = z.object({
  staffId: z.string().uuid(),
});

function getUserAgent(header: string | string[] | undefined): string | null {
  return typeof header === 'string' && header.length > 0 ? header : null;
}

export type HrRoutesOptions = {
  staffService: StaffService;
  reauthWindowMs: number;
  now?: () => Date;
};

export const hrRoutesPlugin: FastifyPluginAsync<HrRoutesOptions> = async (app, options) => {
  const { staffService, reauthWindowMs, now } = options;
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    '/api/v1/staff',
    {
      preHandler: requirePermission(HR_PERMISSIONS.STAFF_READ, 'any'),
      schema: {
        querystring: staffListQuerySchema,
        response: {
          200: staffListResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await staffService.listStaff(request.principal!, request.query);
      return reply.status(200).send(result);
    },
  );

  typedApp.get(
    '/api/v1/staff/:staffId',
    {
      preHandler: requirePermission(HR_PERMISSIONS.STAFF_READ, 'any'),
      schema: {
        params: staffIdParamsSchema,
        response: {
          200: staffDetailSchema,
        },
      },
    },
    async (request, reply) => {
      const record = await staffService.getStaffById(request.principal!, request.params.staffId);
      return reply.status(200).send(record);
    },
  );

  typedApp.post(
    '/api/v1/staff',
    {
      preHandler: requirePermission(
        HR_PERMISSIONS.STAFF_WRITE,
        (request) => (request.body as { branchId?: string } | undefined)?.branchId,
      ),
      schema: {
        body: createStaffRequestSchema,
        response: {
          201: createStaffResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const created = await staffService.createStaff(request.principal!, request.body, {
        ipAddress: request.ip,
        userAgent: getUserAgent(request.headers['user-agent']),
        requestId: request.id,
      });
      return reply.status(201).send(created);
    },
  );

  typedApp.patch(
    '/api/v1/staff/:staffId',
    {
      preHandler: requirePermission(HR_PERMISSIONS.STAFF_WRITE, 'any'),
      schema: {
        params: staffIdParamsSchema,
        body: updateStaffRequestSchema,
        response: {
          200: staffDetailSchema,
        },
      },
    },
    async (request, reply) => {
      const updated = await staffService.updateStaff(
        request.principal!,
        request.params.staffId,
        request.body,
        {
          ipAddress: request.ip,
          userAgent: getUserAgent(request.headers['user-agent']),
          requestId: request.id,
        },
      );
      return reply.status(200).send(updated);
    },
  );

  typedApp.post(
    '/api/v1/staff/:staffId/login',
    {
      preHandler: [
        requirePermission(HR_PERMISSIONS.STAFF_WRITE, 'any'),
        requirePermission(PLATFORM_PERMISSIONS.AUTH_USERS_WRITE, 'any'),
      ],
      schema: {
        params: staffIdParamsSchema,
        body: createStaffLoginRequestSchema.optional(),
        response: {
          201: staffLoginInviteResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await staffService.createStaffLogin(
        request.principal!,
        request.params.staffId,
        request.body ?? {},
        {
          ipAddress: request.ip,
          userAgent: getUserAgent(request.headers['user-agent']),
          requestId: request.id,
        },
      );
      return reply.status(201).send(result);
    },
  );

  typedApp.post(
    '/api/v1/staff/:staffId/login/resend-invite',
    {
      preHandler: [
        requirePermission(HR_PERMISSIONS.STAFF_WRITE, 'any'),
        requirePermission(PLATFORM_PERMISSIONS.AUTH_USERS_WRITE, 'any'),
      ],
      schema: {
        params: staffIdParamsSchema,
        response: {
          200: staffLoginInviteResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await staffService.resendStaffInvite(
        request.principal!,
        request.params.staffId,
        {
          ipAddress: request.ip,
          userAgent: getUserAgent(request.headers['user-agent']),
          requestId: request.id,
        },
      );
      return reply.status(200).send(result);
    },
  );

  typedApp.post(
    '/api/v1/staff/:staffId/deactivate',
    {
      preHandler: requirePermission(HR_PERMISSIONS.STAFF_DEACTIVATE, 'any'),
      schema: {
        params: staffIdParamsSchema,
        body: deactivateStaffRequestSchema.optional(),
        response: {
          200: deactivateStaffResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await staffService.deactivateStaff(
        request.principal!,
        request.params.staffId,
        request.body ?? {},
        {
          ipAddress: request.ip,
          userAgent: getUserAgent(request.headers['user-agent']),
          requestId: request.id,
        },
      );
      return reply.status(200).send(result);
    },
  );

  typedApp.post(
    '/api/v1/staff/:staffId/reactivate',
    {
      preHandler: requireGlobalAdmin,
      schema: {
        params: staffIdParamsSchema,
        body: reactivateStaffRequestSchema.optional(),
        response: {
          200: reactivateStaffResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await staffService.reactivateStaff(
        request.principal!,
        request.params.staffId,
        request.body ?? {},
        {
          ipAddress: request.ip,
          userAgent: getUserAgent(request.headers['user-agent']),
          requestId: request.id,
        },
      );
      return reply.status(200).send(result);
    },
  );

  typedApp.post(
    '/api/v1/staff/:staffId/login/reset',
    {
      preHandler: [requireGlobalAdmin, requireFreshReauthentication(reauthWindowMs, now)],
      schema: {
        params: staffIdParamsSchema,
        body: resetStaffLoginRequestSchema,
        response: {
          200: resetStaffLoginResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await staffService.resetStaffLogin(
        request.principal!,
        request.params.staffId,
        request.body,
        {
          ipAddress: request.ip,
          userAgent: getUserAgent(request.headers['user-agent']),
          requestId: request.id,
        },
      );
      return reply.status(200).send(result);
    },
  );

  typedApp.get(
    '/api/v1/staff/:staffId/photo',
    {
      preHandler: requireAuthenticated,
      schema: {
        params: staffIdParamsSchema,
      },
    },
    async (request, reply) => {
      const photo = await staffService.getStaffPhoto(request.principal!, request.params.staffId);
      reply.header('Content-Type', photo.contentType);
      reply.header('Content-Length', String(photo.byteSize));
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('Content-Disposition', 'inline');
      reply.header('Cross-Origin-Resource-Policy', 'same-origin');
      reply.header('Content-Security-Policy', "default-src 'none'; sandbox");
      return reply.status(200).send(photo.data);
    },
  );

  // Encapsulate binary image content-type parsers strictly to the photo upload route
  // so no JSON HR endpoint accepts raw image payloads.
  await app.register(async (photoUploadScope) => {
    photoUploadScope.addContentTypeParser(
      [...STAFF_PHOTO_ALLOWED_MIME_TYPES],
      { parseAs: 'buffer', bodyLimit: STAFF_PHOTO_MAX_UPLOAD_BYTES },
      (_request, body, done) => {
        done(null, body);
      },
    );

    const typedPhotoApp = photoUploadScope.withTypeProvider<ZodTypeProvider>();

    typedPhotoApp.put(
      '/api/v1/staff/:staffId/photo',
      {
        preHandler: requirePermission(HR_PERMISSIONS.STAFF_WRITE, 'any'),
        bodyLimit: STAFF_PHOTO_MAX_UPLOAD_BYTES,
        schema: {
          params: staffIdParamsSchema,
          response: {
            200: staffPhotoMetadataSchema,
          },
        },
      },
      async (request, reply) => {
        if (!Buffer.isBuffer(request.body)) {
          throw AppError.unsupportedMediaType(
            'Unsupported media type. Upload a JPEG, PNG, or WebP image.',
          );
        }
        const saved = await staffService.uploadStaffPhoto(
          request.principal!,
          request.params.staffId,
          request.body,
          {
            ipAddress: request.ip,
            userAgent: getUserAgent(request.headers['user-agent']),
            requestId: request.id,
          },
        );
        return reply.status(200).send(saved);
      },
    );
  });

  typedApp.delete(
    '/api/v1/staff/:staffId/photo',
    {
      preHandler: requirePermission(HR_PERMISSIONS.STAFF_WRITE, 'any'),
      schema: {
        params: staffIdParamsSchema,
        response: {
          200: deleteStaffPhotoResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await staffService.deleteStaffPhoto(
        request.principal!,
        request.params.staffId,
        {
          ipAddress: request.ip,
          userAgent: getUserAgent(request.headers['user-agent']),
          requestId: request.id,
        },
      );
      return reply.status(200).send(result);
    },
  );
};
