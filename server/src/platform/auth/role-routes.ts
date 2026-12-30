import {
  assignUserRoleRequestSchema,
  assignUserRoleResponseSchema,
  createRoleRequestSchema,
  deleteRoleResponseSchema,
  PERMISSION_CATALOG,
  permissionsCatalogResponseSchema,
  PLATFORM_PERMISSIONS,
  revokeUserRoleResponseSchema,
  roleListQuerySchema,
  roleListResponseSchema,
  roleSummarySchema,
  updateRoleRequestSchema,
  updateRoleResponseSchema,
  userRoleListResponseSchema,
} from '@eye-clinic/shared';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireAuthenticated, requireGlobalAdmin, requirePermission } from './guards.js';
import type { RoleRequestMeta, RoleService } from './role-service.js';

export type RoleRoutesOptions = {
  roleService: RoleService;
};

const roleIdParamsSchema = z.object({
  roleId: z.string().uuid(),
});

const userIdParamsSchema = z.object({
  userId: z.string().uuid(),
});

const userRoleAssignmentParamsSchema = z.object({
  userId: z.string().uuid(),
  assignmentId: z.string().uuid(),
});

function getUserAgent(header: string | string[] | undefined): string | null {
  if (typeof header === 'string') return header.slice(0, 500);
  if (Array.isArray(header) && header[0]) return header[0].slice(0, 500);
  return null;
}

function getRequestMeta(request: {
  ip: string;
  id: string;
  headers: { 'user-agent'?: string | string[] };
}): RoleRequestMeta {
  return {
    ipAddress: request.ip,
    userAgent: getUserAgent(request.headers['user-agent']),
    requestId: request.id,
  };
}

export const roleRoutesPlugin: FastifyPluginAsync<RoleRoutesOptions> = async (app, options) => {
  const { roleService } = options;
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  // Code-defined permission catalogue (roles may only pick from this list).
  typedApp.get(
    '/api/v1/permissions',
    {
      preHandler: requirePermission(PLATFORM_PERMISSIONS.AUTH_ROLES_READ, 'any'),
      schema: {
        response: {
          200: permissionsCatalogResponseSchema,
        },
      },
    },
    async (_request, reply) => {
      return reply.status(200).send({
        permissions: [...PERMISSION_CATALOG],
      });
    },
  );

  typedApp.get(
    '/api/v1/roles',
    {
      preHandler: requirePermission(PLATFORM_PERMISSIONS.AUTH_ROLES_READ, 'any'),
      schema: {
        querystring: roleListQuerySchema,
        response: {
          200: roleListResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await roleService.listRoles(request.principal!, request.query);
      return reply.status(200).send(result);
    },
  );

  typedApp.get(
    '/api/v1/roles/:roleId',
    {
      preHandler: requirePermission(PLATFORM_PERMISSIONS.AUTH_ROLES_READ, 'any'),
      schema: {
        params: roleIdParamsSchema,
        response: {
          200: roleSummarySchema,
        },
      },
    },
    async (request, reply) => {
      const result = await roleService.getRoleById(request.principal!, request.params.roleId);
      return reply.status(200).send(result);
    },
  );

  typedApp.post(
    '/api/v1/roles',
    {
      preHandler: requireGlobalAdmin,
      schema: {
        body: createRoleRequestSchema,
        response: {
          201: roleSummarySchema,
        },
      },
    },
    async (request, reply) => {
      const created = await roleService.createRole(
        request.principal!,
        request.body,
        getRequestMeta(request),
      );
      return reply.status(201).send(created);
    },
  );

  typedApp.patch(
    '/api/v1/roles/:roleId',
    {
      preHandler: requireGlobalAdmin,
      schema: {
        params: roleIdParamsSchema,
        body: updateRoleRequestSchema,
        response: {
          200: updateRoleResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const updated = await roleService.updateRole(
        request.principal!,
        request.params.roleId,
        request.body,
        getRequestMeta(request),
      );
      return reply.status(200).send(updated);
    },
  );

  typedApp.delete(
    '/api/v1/roles/:roleId',
    {
      preHandler: requireGlobalAdmin,
      schema: {
        params: roleIdParamsSchema,
        response: {
          200: deleteRoleResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const deleted = await roleService.deleteRole(
        request.principal!,
        request.params.roleId,
        getRequestMeta(request),
      );
      return reply.status(200).send(deleted);
    },
  );

  typedApp.get(
    '/api/v1/users/:userId/roles',
    {
      preHandler: requireAuthenticated,
      schema: {
        params: userIdParamsSchema,
        response: {
          200: userRoleListResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await roleService.listUserRoles(request.principal!, request.params.userId);
      return reply.status(200).send(result);
    },
  );

  typedApp.post(
    '/api/v1/users/:userId/roles',
    {
      preHandler: requirePermission(PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE, 'any'),
      schema: {
        params: userIdParamsSchema,
        body: assignUserRoleRequestSchema,
        response: {
          201: assignUserRoleResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const assigned = await roleService.assignUserRole(
        request.principal!,
        request.params.userId,
        request.body,
        getRequestMeta(request),
      );
      return reply.status(201).send(assigned);
    },
  );

  typedApp.delete(
    '/api/v1/users/:userId/roles/:assignmentId',
    {
      preHandler: requirePermission(PLATFORM_PERMISSIONS.AUTH_ROLES_MANAGE, 'any'),
      schema: {
        params: userRoleAssignmentParamsSchema,
        response: {
          200: revokeUserRoleResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const revoked = await roleService.revokeUserRole(
        request.principal!,
        request.params.userId,
        request.params.assignmentId,
        getRequestMeta(request),
      );
      return reply.status(200).send(revoked);
    },
  );
};
