import { and, eq } from 'drizzle-orm';
import type { DbExecutor, PlatformDb } from '../../platform/db/index.js';
import { staff } from './schema.js';

export type StaffUserHomeBranch = {
  staffId: string;
  branchId: string;
  isActive: boolean;
};

/**
 * HR service interface used by platform services (Branches, Roles)
 * so no platform or other module queries the `staff` table directly.
 */
export interface HrBranchStaffService {
  hasActiveStaffInBranch(branchId: string, executor?: DbExecutor): Promise<boolean>;
  getStaffByUserId(
    userId: string,
    executor?: DbExecutor,
    options?: { forShare?: boolean },
  ): Promise<StaffUserHomeBranch | null>;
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

    async getStaffByUserId(
      userId: string,
      executor: DbExecutor = db,
      options: { forShare?: boolean } = {},
    ): Promise<StaffUserHomeBranch | null> {
      const baseQuery = executor
        .select({
          staffId: staff.id,
          branchId: staff.branchId,
          isActive: staff.isActive,
        })
        .from(staff)
        .where(eq(staff.userId, userId));

      const [row] = options.forShare
        ? await baseQuery.for('share')
        : await baseQuery.limit(1);

      return row ?? null;
    },
  };
}
