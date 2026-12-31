import type { FastifyPluginAsync } from 'fastify';
import type { AuditService } from '../../platform/audit/index.js';
import type { PlatformUserService, RateLimiter } from '../../platform/auth/index.js';
import type { BranchService } from '../../platform/branches/index.js';
import type { PlatformDb } from '../../platform/db/index.js';
import { hrRoutesPlugin } from './routes.js';
import { createStaffService } from './staff-service.js';

export {
  hasSupportedImageMagicBytes,
  processStaffPhoto,
  type ProcessedStaffPhoto,
} from './photo-processor.js';
export {
  createPostgresStaffPhotoStore,
  type StaffPhotoStore,
  type StoredStaffPhoto,
  type UpsertStaffPhotoInput,
} from './photo-store.js';
export {
  createHrBranchStaffService,
  type HrBranchStaffService,
  type StaffUserHomeBranch,
} from './service.js';
export {
  createStaffService,
  type CreateStaffServiceDeps,
  type StaffRequestMeta,
  type StaffService,
} from './staff-service.js';

export type HrModuleOptions = {
  db: PlatformDb;
  auditService: AuditService;
  branchService: BranchService;
  platformUserService: PlatformUserService;
  rateLimiter: RateLimiter;
  reauthWindowMs: number;
  now?: () => Date;
};

/**
 * HR module Fastify plugin owning staff records, routes, services, and permissions.
 */
export const hrModulePlugin: FastifyPluginAsync<HrModuleOptions> = async (app, options) => {
  const staffService = createStaffService({
    db: options.db,
    auditService: options.auditService,
    branchService: options.branchService,
    platformUserService: options.platformUserService,
    rateLimiter: options.rateLimiter,
    now: options.now,
  });

  await app.register(hrRoutesPlugin, {
    staffService,
    reauthWindowMs: options.reauthWindowMs,
    now: options.now,
  });
};
