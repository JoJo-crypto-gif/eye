import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  customType,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});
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
    middleName: text('middle_name'),
    lastName: text('last_name').notNull(),
    email: text('email'),
    phone: text('phone'),
    jobTitle: text('job_title').notNull(),
    department: text('department'),
    employmentType: text('employment_type'),
    managerStaffId: uuid('manager_staff_id').references((): AnyPgColumn => staff.id, {
      onDelete: 'restrict',
    }),
    hireDate: date('hire_date'),
    probationEndDate: date('probation_end_date'),
    emergencyContactName: text('emergency_contact_name'),
    emergencyContactRelationship: text('emergency_contact_relationship'),
    emergencyContactPhone: text('emergency_contact_phone'),
    dateOfBirth: date('date_of_birth'),
    gender: text('gender'),
    residentialAddress: text('residential_address'),
    personalEmail: text('personal_email'),
    nationalIdNumber: text('national_id_number'),
    isActive: boolean('is_active').notNull().default(true),
    deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('staff_branch_id_idx').on(table.branchId),
    index('staff_branch_active_idx').on(table.branchId, table.isActive),
    index('staff_name_idx').on(table.lastName, table.firstName),
    index('staff_manager_staff_id_idx').on(table.managerStaffId),
    uniqueIndex('staff_email_lower_uq')
      .on(sql`lower(${table.email})`)
      .where(sql`${table.email} IS NOT NULL`),
    check(
      'staff_active_deactivated_chk',
      sql`${table.isActive} = true OR ${table.deactivatedAt} IS NOT NULL`,
    ),
    check(
      'staff_employment_type_chk',
      sql`${table.employmentType} IS NULL OR ${table.employmentType} IN ('full_time', 'part_time', 'contract', 'locum', 'intern')`,
    ),
    check(
      'staff_gender_chk',
      sql`${table.gender} IS NULL OR ${table.gender} IN ('female', 'male', 'other', 'prefer_not_to_say')`,
    ),
    check(
      'staff_not_own_manager_chk',
      sql`${table.managerStaffId} IS NULL OR ${table.managerStaffId} <> ${table.id}`,
    ),
    check(
      'staff_probation_after_hire_chk',
      sql`${table.hireDate} IS NULL OR ${table.probationEndDate} IS NULL OR ${table.probationEndDate} >= ${table.hireDate}`,
    ),
  ],
);

export type StaffRow = typeof staff.$inferSelect;
export type NewStaffRow = typeof staff.$inferInsert;

/**
 * Stateless PostgreSQL storage for sanitized, resized staff profile avatars (`512x512` WebP).
 * Stored in a separate table from `staff` so directory queries never load binary image bytes.
 */
export const staffPhotos = pgTable(
  'staff_photos',
  {
    staffId: uuid('staff_id')
      .primaryKey()
      .references(() => staff.id, { onDelete: 'cascade' }),
    contentType: text('content_type').notNull(),
    byteSize: integer('byte_size').notNull(),
    sha256: text('sha256').notNull(),
    data: bytea('data').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('staff_photos_content_type_chk', sql`${table.contentType} = 'image/webp'`),
    check(
      'staff_photos_byte_size_chk',
      sql`${table.byteSize} > 0 AND ${table.byteSize} <= 524288`,
    ),
  ],
);

export type StaffPhotoRow = typeof staffPhotos.$inferSelect;
export type NewStaffPhotoRow = typeof staffPhotos.$inferInsert;
