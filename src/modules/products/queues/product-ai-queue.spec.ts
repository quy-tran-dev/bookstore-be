jest.mock('uuid', () => ({
  v7: () => '019a0000-0000-7000-8000-000000000088',
}));

jest.mock('@nestjs/cache-manager', () => ({
  CACHE_MANAGER: 'CACHE_MANAGER',
}));

jest.mock('@xenova/transformers', () => ({
  pipeline: jest.fn(),
}));

import { ProductsService } from '../products.service';
import {
  JOB_SYNC_PRODUCT_AI,
  ProductAiProducer,
} from './product-ai.producer';
import { ProductAiProcessor } from './product-ai.processor';
import { EmbeddingStatus } from '@app/common/enums/embedding-status.enum';

describe('Async Product AI Queue (ProductAiProducer, ProductAiProcessor & ProductsService)', () => {
  let mockProductRepo: any;
  let mockCategoryRepo: any;
  let mockMediaService: any;
  let mockAiService: any;
  let mockCacheManager: any;
  let mockBullQueue: any;
  let productAiProducer: ProductAiProducer;
  let productAiProcessor: ProductAiProcessor;
  let productsService: ProductsService;

  beforeEach(() => {
    mockProductRepo = {
      findOne: jest.fn(),
      create: jest.fn((data: any) => ({ id: 'prod-1', ...data })),
      save: jest.fn(async (data: any) => ({ id: data.id || 'prod-1', ...data })),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    mockCategoryRepo = {
      findBy: jest.fn().mockResolvedValue([{ id: 'cat-1', name: 'Lập Trình' }]),
    };

    mockMediaService = {
      moveMediaGroupToSubfolder: jest.fn().mockResolvedValue(undefined),
    };

    mockAiService = {
      generateSeoKeywords: jest.fn().mockResolvedValue('clean code, lap trinh, solid'),
      generateEmbedding: jest.fn().mockResolvedValue(new Array(384).fill(0.05)),
    };

    mockCacheManager = {
      del: jest.fn().mockResolvedValue(undefined),
    };

    mockBullQueue = {
      add: jest.fn().mockResolvedValue({ id: 'job-1' }),
    };

    productAiProducer = new ProductAiProducer(mockBullQueue);
    productAiProcessor = new ProductAiProcessor(
      mockProductRepo,
      mockCategoryRepo,
      mockAiService,
      mockCacheManager,
    );

    productsService = new ProductsService(
      mockProductRepo,
      mockCategoryRepo,
      mockMediaService,
      mockAiService,
      mockCacheManager,
      productAiProducer,
    );
  });

  it('ProductsService.create() phải lưu sản phẩm NGAY LẬP TỨC không chờ AI và đẩy job vào Redis Bull Queue', async () => {
    // validateSlugDuplication -> null (không trùng slug)
    mockProductRepo.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'prod-1',
        name: 'Clean Code',
        slug: 'clean-code',
      });

    const result = await productsService.create(
      {
        name: 'Clean Code',
        shortDescribe: 'Sách hướng dẫn viết mã sạch',
        categoryIds: ['cat-1'],
        price: 200000,
      },
      'admin-1',
    );

    expect(result.id).toBe('prod-1');
    // KHÔNG được gọi AI đồng bộ làm chậm API!
    expect(mockAiService.generateSeoKeywords).not.toHaveBeenCalled();
    expect(mockAiService.generateEmbedding).not.toHaveBeenCalled();
    // Phải đẩy job vào Redis Queue
    expect(mockBullQueue.add).toHaveBeenCalledWith(
      JOB_SYNC_PRODUCT_AI,
      expect.objectContaining({
        productId: 'prod-1',
        name: 'Clean Code',
        shortDescribe: 'Sách hướng dẫn viết mã sạch',
        categoryIds: ['cat-1'],
      }),
      expect.objectContaining({ attempts: 3, removeOnComplete: true }),
    );
  });

  it('ProductsService.update() KHÔNG đẩy job AI nếu chỉ sửa giá/tồn kho, nhưng CÓ đẩy job nền khi sửa seoKeywords/name', async () => {
    const existingEntity = {
      id: 'prod-1',
      name: 'Clean Code',
      slug: 'clean-code',
      shortDescribe: 'Mô tả cũ',
      seoKeywords: 'clean code',
      categories: [{ id: 'cat-1' }],
      authors: [],
      albums: [],
      bookDetail: null,
    };

    // Case 1: Chỉ sửa giá -> KHÔNG đẩy job AI
    mockProductRepo.findOne
      .mockResolvedValueOnce({ ...existingEntity })
      .mockResolvedValueOnce({ ...existingEntity, price: 250000 });

    await productsService.update('prod-1', { price: 250000 }, 'admin-1');
    expect(mockBullQueue.add).not.toHaveBeenCalled();

    // Case 2: Sửa tay seoKeywords -> Lưu ngay seoKeywords mới + đẩy job nền tính lại embedding
    mockProductRepo.findOne
      .mockResolvedValueOnce({ ...existingEntity })
      .mockResolvedValueOnce({
        ...existingEntity,
        seoKeywords: 'clean code, solid, robert martin',
      });

    await productsService.update(
      'prod-1',
      { seoKeywords: 'clean code, solid, robert martin' },
      'admin-1',
    );

    expect(mockAiService.generateEmbedding).not.toHaveBeenCalled();
    expect(mockBullQueue.add).toHaveBeenCalledTimes(1);
    expect(mockBullQueue.add).toHaveBeenCalledWith(
      JOB_SYNC_PRODUCT_AI,
      expect.objectContaining({
        productId: 'prod-1',
        manualSeoKeywords: 'clean code, solid, robert martin',
      }),
      expect.any(Object),
    );
  });

  it('ProductAiProcessor phải chạy nền sinh seoKeywords + embedding 384 chiều, chỉ update 2 cột AI và xóa cache sản phẩm', async () => {
    mockProductRepo.findOne.mockResolvedValue({
      id: 'prod-1',
      slug: 'clean-code',
      name: 'Clean Code',
    });

    const jobResult = await productAiProcessor.handleSyncProductAi({
      data: {
        productId: 'prod-1',
        name: 'Clean Code',
        shortDescribe: 'Sách hướng dẫn viết mã sạch',
        categoryIds: ['cat-1'],
      },
    } as any);

    expect(mockAiService.generateSeoKeywords).toHaveBeenCalledTimes(1);
    expect(mockAiService.generateEmbedding).toHaveBeenCalledTimes(1);
    expect(mockProductRepo.update).toHaveBeenCalledWith(
      'prod-1',
      expect.objectContaining({
        seoKeywords: 'clean code, lap trinh, solid',
        embedding: expect.stringMatching(/^\[0\.05,/),
        embeddingStatus: EmbeddingStatus.SYNCED,
        embeddingError: null,
        embeddingUpdatedAt: expect.any(Date),
      }),
    );
    expect(mockCacheManager.del).toHaveBeenCalledWith('/apis/v1/products/id/prod-1');
    expect(mockCacheManager.del).toHaveBeenCalledWith('/apis/v1/products/clean-code');
    expect(jobResult.vectorDim).toBe(384);
  });

  it('ProductAiProcessor phải đặt manualSeoKeywords lên đầu + ghép từ khóa AI khi skipAiKeywordExtraction=false, bỏ qua Ollama khi skipAiKeywordExtraction=true và bỏ qua nếu sách đã xóa', async () => {
    // 1. Có manualSeoKeywords & skipAiKeywordExtraction=true -> KHÔNG gọi Ollama, chỉ nhúng MiniLM nền
    mockProductRepo.findOne.mockResolvedValueOnce({
      id: 'prod-2',
      slug: 'ddia',
      name: 'DDIA',
    });

    await productAiProcessor.handleSyncProductAi({
      data: {
        productId: 'prod-2',
        name: 'DDIA',
        shortDescribe: 'Distributed systems',
        categoryIds: [],
        manualSeoKeywords: 'ddia, distributed systems',
        skipAiKeywordExtraction: true,
      },
    } as any);

    expect(mockAiService.generateSeoKeywords).not.toHaveBeenCalled();
    expect(mockAiService.generateEmbedding).toHaveBeenCalledTimes(1);
    expect(mockProductRepo.update).toHaveBeenCalledWith(
      'prod-2',
      expect.objectContaining({ seoKeywords: 'ddia, distributed systems' }),
    );

    // 2. Có manualSeoKeywords & skipAiKeywordExtraction=false -> đặt manual lên đầu + ghép từ khóa AI phía sau
    mockProductRepo.findOne.mockResolvedValueOnce({
      id: 'prod-3',
      slug: 'clean-code',
      name: 'Clean Code',
    });
    await productAiProcessor.handleSyncProductAi({
      data: {
        productId: 'prod-3',
        name: 'Clean Code',
        shortDescribe: 'Sách viết code sạch',
        categoryIds: [],
        manualSeoKeywords: 'ma sach',
        skipAiKeywordExtraction: false,
      },
    } as any);
    expect(mockAiService.generateSeoKeywords).toHaveBeenCalledTimes(1);
    expect(mockProductRepo.update).toHaveBeenCalledWith(
      'prod-3',
      expect.objectContaining({
        seoKeywords: 'ma sach, clean code, lap trinh, solid',
      }),
    );

    // 3. Sách đã bị xóa trước khi worker chạy -> bỏ qua an toàn
    mockProductRepo.findOne.mockResolvedValueOnce(null);
    const skipped = await productAiProcessor.handleSyncProductAi({
      data: {
        productId: 'prod-deleted',
        name: 'Deleted Book',
        categoryIds: [],
      },
    } as any);
    expect(skipped).toEqual({ skipped: true, reason: 'PRODUCT_NOT_FOUND' });
  });

  it('ProductAiProcessor.onFailed phải đánh dấu embeddingStatus=FAILED + lưu lý do lỗi, và regenerateProductEmbedding phải reset về PENDING rồi đẩy lại vào Queue', async () => {
    // 1. Khi Worker thất bại sau các lần retry -> đánh dấu FAILED + ghi nhận embeddingError
    await productAiProcessor.onFailed(
      {
        name: JOB_SYNC_PRODUCT_AI,
        attemptsMade: 3,
        data: { productId: 'prod-err-1', name: 'Sách Lỗi' },
      } as any,
      new Error('Ollama timeout 8000ms'),
    );

    expect(mockProductRepo.update).toHaveBeenCalledWith('prod-err-1', {
      embeddingStatus: EmbeddingStatus.FAILED,
      embeddingError: 'Ollama timeout 8000ms',
    });

    // 2. Admin bấm tạo lại Embedding cho 1 cuốn sách -> reset PENDING + đẩy lại vào Redis Queue
    mockProductRepo.findOne.mockResolvedValueOnce({
      id: 'prod-err-1',
      name: 'Sách Lỗi',
      shortDescribe: 'Mô tả sách lỗi',
      seoKeywords: 'sach loi, demo',
      categories: [{ id: 'cat-1' }],
    });

    const regenRes = await productsService.regenerateProductEmbedding(
      'prod-err-1',
      false,
    );

    expect(regenRes.queued).toBe(true);
    expect(regenRes.embeddingStatus).toBe(EmbeddingStatus.PENDING);
    expect(mockProductRepo.update).toHaveBeenCalledWith('prod-err-1', {
      embeddingStatus: EmbeddingStatus.PENDING,
      embeddingError: null,
    });
    expect(mockBullQueue.add).toHaveBeenCalledWith(
      JOB_SYNC_PRODUCT_AI,
      expect.objectContaining({
        productId: 'prod-err-1',
        manualSeoKeywords: 'sach loi, demo',
        skipAiKeywordExtraction: true,
      }),
      expect.any(Object),
    );
  });
});
