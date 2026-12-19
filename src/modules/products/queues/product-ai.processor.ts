import { Processor, Process, OnQueueFailed } from '@nestjs/bull';
import { Inject, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import type { Job } from 'bull';
import { Product } from '../entities/product.entity';
import { Category } from '../../categories/entities/category.entity';
import { AiService } from '../../ai/ai.service';
import { DiscordService } from '../../discord/discord.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { NotificationType } from '@app/common/enums/notification-type.enum';
import { EmbeddingStatus } from '@app/common/enums/embedding-status.enum';
import {
  JOB_SYNC_PRODUCT_AI,
  PRODUCT_AI_QUEUE,
  SyncProductAiPayload,
} from './product-ai.producer';

@Processor(PRODUCT_AI_QUEUE)
export class ProductAiProcessor {
  private readonly logger = new Logger(ProductAiProcessor.name);

  constructor(
    @InjectRepository(Product)
    private readonly productRepository: Repository<Product>,
    @InjectRepository(Category)
    private readonly categoryRepository: Repository<Category>,
    private readonly aiService: AiService,
    @Optional()
    @Inject(CACHE_MANAGER)
    private readonly cacheManager?: Cache,
    @Optional()
    private readonly discordService?: DiscordService,
    @Optional()
    private readonly notificationsService?: NotificationsService,
  ) {}

  @Process(JOB_SYNC_PRODUCT_AI)
  async handleSyncProductAi(job: Job<SyncProductAiPayload>) {
    const {
      productId,
      name,
      shortDescribe = '',
      categoryIds = [],
      manualSeoKeywords,
      skipAiKeywordExtraction = false,
    } = job.data;

    const startTime = Date.now();
    this.logger.log(
      `[Worker] Bắt đầu sinh SEO Keywords & Vector Embedding nền cho sản phẩm [${productId}]...`,
    );

    // 1. Kiểm tra sản phẩm còn tồn tại (chưa bị xóa) trước khi tốn tài nguyên gọi AI
    const existingProduct = await this.productRepository.findOne({
      where: { id: productId },
      select: { id: true, slug: true, name: true },
    });

    if (!existingProduct) {
      this.logger.warn(
        `[Worker] Bỏ qua sản phẩm [${productId}] vì đã bị xóa trước khi worker xử lý.`,
      );
      return { skipped: true, reason: 'PRODUCT_NOT_FOUND' };
    }

    // 2. Lấy tên danh mục để làm ngữ cảnh cho AI
    let categoryNamesString = '';
    if (categoryIds.length > 0) {
      const categories = await this.categoryRepository.findBy({
        id: In(categoryIds),
      });
      categoryNamesString = categories.map((c) => c.name).join(', ');
    }

    // 3. Đặt từ khóa Admin nhập tay lên đầu và ghép từ khóa AI (Ollama) phía sau (trừ khi skipAiKeywordExtraction = true)
    let aiKeywords = '';
    if (!skipAiKeywordExtraction && shortDescribe) {
      aiKeywords = await this.aiService.generateSeoKeywords(
        name,
        shortDescribe,
        categoryNamesString,
      );
    }
    const seoKeywords = this.mergeSeoKeywords(manualSeoKeywords, aiKeywords);

    // 4. Tạo Vector Embedding 384 chiều bằng MiniLM-L12-v2
    const textToEmbed = `Danh mục: ${categoryNamesString}. Tên sách: ${name}. Từ khóa: ${seoKeywords}`;
    const embedding = await this.aiService.generateEmbedding(textToEmbed);

    if (!Array.isArray(embedding) || embedding.length === 0) {
      throw new Error(
        'Mô hình MiniLM-L12-v2 chưa sẵn sàng hoặc trả về vector rỗng.',
      );
    }

    // 5. Cập nhật CHỈ các cột AI (seoKeywords, embedding, embeddingStatus = SYNCED) để KHÔNG ghi đè tồn kho/giá
    // PostgreSQL GENERATED ALWAYS AS (...) STORED sẽ tự động đồng bộ document_with_weights + GIN + HNSW index!
    const updatePayload: Record<string, any> = {
      embedding: `[${embedding.join(',')}]`,
      embeddingStatus: EmbeddingStatus.SYNCED,
      embeddingError: null,
      embeddingUpdatedAt: new Date(),
    };
    if (seoKeywords) {
      updatePayload.seoKeywords = seoKeywords;
    }

    await this.productRepository.update(productId, updatePayload);

    // 6. Xóa cache chi tiết sản phẩm để lần đọc kế tiếp nhận seoKeywords mới nhất
    if (this.cacheManager) {
      try {
        const cacheKeys = [`/apis/v1/products/id/${productId}`];
        if (existingProduct.slug) {
          cacheKeys.push(`/apis/v1/products/${existingProduct.slug}`);
        }
        await Promise.all(cacheKeys.map((k) => this.cacheManager!.del(k)));
      } catch {
        // Không fail job nếu xóa cache lỗi tạm thời
      }
    }

    const elapsedMs = Date.now() - startTime;
    this.logger.log(
      `[Worker] ✅ Hoàn tất đồng bộ AI Embedding nền cho sản phẩm [${productId}] trong ${elapsedMs}ms.`,
    );

    return {
      productId,
      seoKeywords,
      vectorDim: Array.isArray(embedding) ? embedding.length : 0,
      elapsedMs,
    };
  }

  private mergeSeoKeywords(
    manualKeywords?: string,
    aiKeywords?: string,
  ): string {
    const cleanManual = (manualKeywords || '')
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    const cleanAi = (aiKeywords || '')
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);

    const seen = new Set<string>();
    const merged: string[] = [];

    for (const kw of [...cleanManual, ...cleanAi]) {
      const lower = kw.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        merged.push(kw);
      }
    }

    return merged.join(', ');
  }

  @OnQueueFailed()
  async onFailed(job: Job<SyncProductAiPayload>, error: Error) {
    const productId = job.data?.productId;
    const errorMessage = (error?.message || 'Lỗi không xác định khi sinh AI Embedding').slice(0, 500);

    this.logger.error(
      `[Worker] Job [${job.name}] cho sản phẩm [${productId}] thất bại (attempt ${job.attemptsMade}): ${errorMessage}`,
    );

    // Đánh dấu trạng thái FAILED + lưu lý do lỗi vào DB để Admin thấy cảnh báo và bấm đồng bộ lại
    if (productId) {
      try {
        await this.productRepository.update(productId, {
          embeddingStatus: EmbeddingStatus.FAILED,
          embeddingError: errorMessage,
        });
      } catch (dbErr: any) {
        this.logger.error(
          `Không thể cập nhật embeddingStatus=FAILED cho sản phẩm [${productId}]: ${dbErr?.message || dbErr}`,
        );
      }
    }

    this.discordService?.sendLog(
      'ERROR',
      `⚠️ Job nền [${job.name}] sinh AI Embedding cho sách **${job.data?.name || productId}** thất bại!\nLý do: ${errorMessage}\n👉 Vào Admin > Đồng bộ AI Embedding để chạy lại.`,
      'ProductAiProcessor',
    );

    if (this.notificationsService) {
      void this.notificationsService.notifyAdmin({
        type: NotificationType.EMBEDDING_FAILED,
        title: 'Lỗi đồng bộ AI Embedding',
        message: `Sản phẩm "${job.data?.name || productId}" gặp lỗi khi sinh AI Embedding: ${errorMessage}`,
        metadata: {
          productId,
          productName: job.data?.name,
          jobName: job.name,
        },
      });
    }
  }
}
