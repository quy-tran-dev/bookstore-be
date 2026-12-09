import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Bổ sung các cột theo dõi trạng thái đồng bộ Vector Embedding nền cho bảng products:
 * - embedding_status: PENDING | SYNCED | FAILED
 * - embedding_error: Lý do lỗi gần nhất khi Worker thất bại
 * - embedding_updated_at: Thời điểm đồng bộ Vector thành công gần nhất
 * Đồng thời backfill các sách đã có embedding != NULL sang SYNCED.
 */
export class AddEmbeddingStatusToProducts1789500000005
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$ BEGIN
        CREATE TYPE "public"."products_embedding_status_enum" AS ENUM('PENDING', 'SYNCED', 'FAILED');
      EXCEPTION
        WHEN duplicate_object THEN null;
      END $$;
    `);

    await queryRunner.query(`
      ALTER TABLE "products"
      ADD COLUMN IF NOT EXISTS "embedding_status" "public"."products_embedding_status_enum" NOT NULL DEFAULT 'PENDING',
      ADD COLUMN IF NOT EXISTS "embedding_error" text,
      ADD COLUMN IF NOT EXISTS "embedding_updated_at" TIMESTAMP WITH TIME ZONE;
    `);

    // Backfill: Các cuốn sách đã có vector 384 chiều sẵn -> đánh dấu SYNCED
    await queryRunner.query(`
      UPDATE "products"
      SET "embedding_status" = 'SYNCED',
          "embedding_updated_at" = COALESCE("updated_at", NOW())
      WHERE "embedding" IS NOT NULL;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "products"
      DROP COLUMN IF EXISTS "embedding_updated_at",
      DROP COLUMN IF EXISTS "embedding_error",
      DROP COLUMN IF EXISTS "embedding_status";
    `);
    await queryRunner.query(
      `DROP TYPE IF EXISTS "public"."products_embedding_status_enum"`,
    );
  }
}
