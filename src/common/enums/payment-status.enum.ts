export enum PaymentStatus {
  UNPAID = 'UNPAID',     // Chưa thanh toán
  PAID = 'PAID',         // Đã thanh toán
  FAILED = 'FAILED',     // Thanh toán lỗi
  REFUNDED = 'REFUNDED', // Đã hoàn tiền (khi hủy đơn đã thanh toán VNPAY)
}