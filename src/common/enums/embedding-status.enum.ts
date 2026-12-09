export enum EmbeddingStatus {
  PENDING = 'PENDING', // Đang chờ Worker Redis sinh / cập nhật Vector Embedding
  SYNCED = 'SYNCED',   // Vector Embedding đã đồng bộ khớp với dữ liệu mới nhất
  FAILED = 'FAILED',   // Lỗi sau khi retry (hoặc lỗi kết nối Queue), cần Admin chạy lại
}
