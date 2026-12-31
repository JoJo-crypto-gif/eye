import { eq } from 'drizzle-orm';
import type { DbExecutor, PlatformDb } from '../../platform/db/index.js';
import { staffPhotos } from './schema.js';

export type StoredStaffPhoto = {
  staffId: string;
  contentType: 'image/webp';
  byteSize: number;
  sha256: string;
  data: Buffer;
  updatedAt: Date;
};

export type UpsertStaffPhotoInput = {
  staffId: string;
  contentType: 'image/webp';
  byteSize: number;
  sha256: string;
  data: Buffer;
  now: Date;
};

/**
 * Storage abstraction for staff profile photos.
 * Backed by PostgreSQL `staff_photos` so the Fastify app stays 100% stateless across copies
 * and can later swap to object storage without changing HR service logic.
 */
export interface StaffPhotoStore {
  getPhoto(staffId: string, executor?: DbExecutor): Promise<StoredStaffPhoto | null>;
  getPhotoSha256(staffId: string, executor?: DbExecutor): Promise<string | null>;
  upsertPhoto(
    input: UpsertStaffPhotoInput,
    executor?: DbExecutor,
  ): Promise<{ previousSha256: string | null }>;
  deletePhoto(staffId: string, executor?: DbExecutor): Promise<{ previousSha256: string | null }>;
}

export function createPostgresStaffPhotoStore(db: PlatformDb): StaffPhotoStore {
  return {
    async getPhoto(staffId, executor = db) {
      const [row] = await executor
        .select()
        .from(staffPhotos)
        .where(eq(staffPhotos.staffId, staffId))
        .limit(1);
      if (!row) return null;
      return {
        staffId: row.staffId,
        contentType: 'image/webp',
        byteSize: row.byteSize,
        sha256: row.sha256,
        data: Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data),
        updatedAt: row.updatedAt,
      };
    },

    async getPhotoSha256(staffId, executor = db) {
      const [row] = await executor
        .select({ sha256: staffPhotos.sha256 })
        .from(staffPhotos)
        .where(eq(staffPhotos.staffId, staffId))
        .limit(1);
      return row?.sha256 ?? null;
    },

    async upsertPhoto(input, executor = db) {
      const [existing] = await executor
        .select({ sha256: staffPhotos.sha256 })
        .from(staffPhotos)
        .where(eq(staffPhotos.staffId, input.staffId))
        .limit(1);

      await executor
        .insert(staffPhotos)
        .values({
          staffId: input.staffId,
          contentType: input.contentType,
          byteSize: input.byteSize,
          sha256: input.sha256,
          data: input.data,
          createdAt: input.now,
          updatedAt: input.now,
        })
        .onConflictDoUpdate({
          target: staffPhotos.staffId,
          set: {
            contentType: input.contentType,
            byteSize: input.byteSize,
            sha256: input.sha256,
            data: input.data,
            updatedAt: input.now,
          },
        });

      return { previousSha256: existing?.sha256 ?? null };
    },

    async deletePhoto(staffId, executor = db) {
      const [deleted] = await executor
        .delete(staffPhotos)
        .where(eq(staffPhotos.staffId, staffId))
        .returning({ sha256: staffPhotos.sha256 });
      return { previousSha256: deleted?.sha256 ?? null };
    },
  };
}
