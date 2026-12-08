import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Bổ sung 2 chỉ mục HNSW (Hierarchical Navigable Small World) cho cột embedding vector(384):
 * - idx_products_embedding_cosine_hnsw (vector_cosine_ops): Tăng tốc toán tử Cosine Distance (<=>) cho truy vấn dài & Recommendations.
 * - idx_products_embedding_l2_hnsw (vector_l2_ops): Tăng tốc toán tử Euclidean L2 Distance (<->) cho truy vấn ngắn trong Dual-Adaptive Hybrid Search.
 */
export class AddHnswVectorIndexes1789500000003 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_products_embedding_cosine_hnsw
      ON products
      USING hnsw (embedding vector_cosine_ops)
      WITH (m = 16, ef_construction = 64);
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_products_embedding_l2_hnsw
      ON products
      USING hnsw (embedding vector_l2_ops)
      WITH (m = 16, ef_construction = 64);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS idx_products_embedding_l2_hnsw`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS idx_products_embedding_cosine_hnsw`,
    );
  }
}
