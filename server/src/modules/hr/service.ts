import { and, eq } from 'drizzle-orm';
import type { DbExecutor, PlatformDb } from '../../platform/db/index.js';
import { staff } from './schema.js';

/**
 * HR service interface used by platform services (such as Branches)
 * so no platform or other module queries the `staff` table directly.
 */
export interface HrBranchStaffService {
  hasActiveStaffInBranch(branchId: string, executor?: DbExecutor): Promise<boolean>;
}

export function createHrBranchStaffService(db: PlatformDb): HrBranchStaffService {
  return {
    async hasActiveStaffInBranch(branchId: string, executor: DbExecutor = db): Promise<boolean> {
      const rows = await executor
        .select({ id: staff.id })
        .from(staff)
        .where(and(eq(staff.branchId, branchId), eq(staff.isActive, true)))
        .limit(1);
      return rows.length > 0;
    },
  };
}
