import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { branches, users } from '../../platform/db/schema/index.js';

/**
 * HR-owned staff records.
 * - `branch_id` is the staff member's home branch (separate from user role access).
 * - `user_id` is nullable and unique: HR chooses whether a staff member gets a login (default: no),
 *   and a user links to at most one staff record.
 */
export const staff = pgTable(
  'staff',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    userId: uuid('user_id')
      .unique()
      .references(() => users.id, { onDelete: 'restrict' }),
    employeeCode: text('employee_code').notNull().unique(),
    firstName: text('first_name').notNull(),
    lastName: text('last_name').notNull(),
    email: text('email'),
    phone: text('phone'),
    jobTitle: text('job_title').notNull(),
    department: text('department'),
    hireDate: date('hire_date'),
    isActive: boolean('is_active').notNull().default(true),
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('staff_branch_id_idx').on(table.branchId),
    index('staff_branch_active_idx').on(table.branchId, table.isActive),
    index('staff_name_idx').on(table.lastName, table.firstName),
    uniqueIndex('staff_email_lower_uq')
      .on(sql`lower(${table.email})`)
      .where(sql`${table.email} IS NOT NULL`),
    check(
      'staff_active_deactivated_chk',
      sql`${table.isActive} = true OR ${table.deactivatedAt} IS NOT NULL`,
    ),
  ],
);

export type StaffRow = typeof staff.$inferSelect;
export type NewStaffRow = typeof staff.$inferInsert;
