import type { FastifyPluginAsync } from 'fastify';

export { createHrBranchStaffService, type HrBranchStaffService } from './service.js';

/**
 * HR module Fastify plugin placeholder.
 * Schema (`staff`) is defined in `./schema.ts`.
 * Staff HTTP routes will be added in Phase 3 Step 3.
 */
export const hrModulePlugin: FastifyPluginAsync = async () => {
  // Staff routes are added in Phase 3 Step 3.
};
