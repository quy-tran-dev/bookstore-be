import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Bổ sung giá trị 'REFUNDED' vào enum trạng thái thanh toán của bảng orders và payments
 * phục vụ luồng hoàn tiền khi khách/admin hủy đơn hàng đã thanh toán VNPAY.
 */
export class AddRefundedPaymentStatus1789500000004 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."orders_paymentstatus_enum" ADD VALUE IF NOT EXISTS 'REFUNDED'`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."payments_status_enum" ADD VALUE IF NOT EXISTS 'REFUNDED'`,
    );
  }

  public async down(): Promise<void> {
    // PostgreSQL không hỗ trợ DROP VALUE trực tiếp trên ENUM type an toàn khi đã có dữ liệu
  }
}
