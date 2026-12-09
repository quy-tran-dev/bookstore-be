import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import type { Queue } from 'bull';

export const PRODUCT_AI_QUEUE = 'product_ai_queue';
export const JOB_SYNC_PRODUCT_AI = 'job_sync_product_ai';

export interface SyncProductAiPayload {
  productId: string;
  name: string;
  shortDescribe?: string;
  categoryIds: string[];
  manualSeoKeywords?: string;
  skipAiKeywordExtraction?: boolean;
}

@Injectable()
export class ProductAiProducer {
  private readonly logger = new Logger(ProductAiProducer.name);

  constructor(
    @InjectQueue(PRODUCT_AI_QUEUE)
    private readonly productAiQueue: Queue,
  ) {}

  private readonly defaultOptions = {
    attempts: 3, // Tự động thử lại tối đa 3 lần nếu Ollama/AI bận
    backoff: { type: 'exponential', delay: 3000 },
    removeOnComplete: true, // Hoàn tất thì xóa khỏi Redis cho nhẹ RAM
    removeOnFail: 20, // Giữ lại tối đa 20 job lỗi gần nhất để debug
  };

  /**
   * Đẩy tác vụ sinh SEO Keywords (Ollama) & Vector Embedding 384 chiều (MiniLM) vào Redis Queue
   * để API tạo/sửa sản phẩm trả về ngay lập tức (~30-50ms) mà không phải chờ AI.
   */
  async queueSyncProductAi(payload: SyncProductAiPayload): Promise<boolean> {
    try {
      await this.productAiQueue.add(
        JOB_SYNC_PRODUCT_AI,
        payload,
        this.defaultOptions,
      );
      this.logger.log(
        `Đã đẩy job sinh AI Embedding cho sản phẩm [${payload.productId}] vào Redis Queue (${PRODUCT_AI_QUEUE})`,
      );
      return true;
    } catch (error: any) {
      // Không làm chết luồng lưu sản phẩm chính nếu Redis Queue tạm thời gặp sự cố
      this.logger.warn(
        `Không thể đẩy job AI vào Redis Queue cho sản phẩm [${payload.productId}]: ${error?.message || error}`,
      );
      return false;
    }
  }
}
