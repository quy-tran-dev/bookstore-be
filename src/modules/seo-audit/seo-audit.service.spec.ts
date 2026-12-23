jest.mock('uuid', () => ({
  v7: () => '019a0000-0000-7000-8000-000000000001',
}));

jest.mock('@xenova/transformers', () => ({
  pipeline: jest.fn(),
}));

import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { NotFoundException } from '@nestjs/common';
import { SeoAuditService } from './seo-audit.service';
import { SeoAudit } from './entities/seo-audit.entity';
import { Product } from '../products/entities/product.entity';
import { AiService } from '../ai/ai.service';

describe('SeoAuditService - Kiểm thử hệ thống chấm điểm SEO 6 tiêu chí (Thang 100 điểm)', () => {
  let service: SeoAuditService;

  const mockSeoAuditRepository = {
    create: jest.fn((dto) => ({ ...dto, createdAt: new Date() })),
    save: jest.fn(async (entity) => entity),
    findOne: jest.fn(),
    find: jest.fn(),
  };

  const mockProductRepository = {
    findOne: jest.fn(),
  };

  const mockAiService = {
    generateEmbedding: jest.fn(async () => [0.5, 0.5, 0.5]),
    computeCosineSimilarity: jest.fn(() => 0.72),
    generateSeoAuditAdvice: jest.fn(async (weakPoints: string[]) =>
      weakPoints.map((w) => `[Gợi ý AI] ${w}`),
    ),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SeoAuditService,
        {
          provide: getRepositoryToken(SeoAudit),
          useValue: mockSeoAuditRepository,
        },
        {
          provide: getRepositoryToken(Product),
          useValue: mockProductRepository,
        },
        {
          provide: AiService,
          useValue: mockAiService,
        },
      ],
    }).compile();

    service = module.get<SeoAuditService>(SeoAuditService);
  });

  it('phải đạt điểm EXCELLENT (100/100) khi bài viết đáp ứng tối ưu cả 6 tiêu chí SEO', async () => {
    // Tạo 3 đoạn văn cân đối (~100 từ mỗi đoạn, tổng ~300 từ) và xuất hiện từ khóa "Clean Code" 3 lần (~2.0% mật độ từ khóa)
    const buildParagraph = (stepStart: number) =>
      Array.from(
        { length: 4 },
        (_, idx) =>
          `Kiến trúc phần mềm hiện đại đòi hỏi quy trình kiểm thử tự động và thiết kế mô đun rõ ràng ở bước ${stepStart + idx}.`,
      ).join(' ');

    const result = await service.analyzeDraft({
      title: 'Clean Code - Nghệ Thuật Viết Mã Sạch Cho Kỹ Sư Phần Mềm Việt', // 60 ký tự (nằm trong 40 - 65)
      shortDescribe:
        'Cuốn sách Clean Code cung cấp quy tắc viết mã nguồn dễ đọc, dễ bảo trì và nâng cao tư duy thiết kế hệ thống phần mềm chuyên nghiệp cho lập trình viên.', // 151 ký tự (nằm trong 120 - 160)
      focusKeyword: 'Clean Code',
      albumImages: [
        {
          url: '/uploads/products/clean-code.jpg',
          altText: 'Bìa trước cuốn sách Clean Code bản tiếng Việt',
        },
      ],
      sections: [
        {
          id: 'h-1',
          type: 'heading',
          heading: { level: 2, text: 'Giới thiệu tổng quan về Clean Code' },
        },
        {
          id: 'p-1',
          type: 'paragraph',
          content: `Triết lý Clean Code giúp lập trình viên xây dựng thói quen đặt tên biến tường minh và tổ chức hàm ngắn gọn. ${buildParagraph(1)}`,
        },
        {
          id: 'h-2',
          type: 'heading',
          heading: { level: 3, text: 'Giá trị thực tiễn cho đội ngũ kỹ thuật' },
        },
        {
          id: 'p-2',
          type: 'paragraph',
          content: `Khi áp dụng Clean Code vào dự án thực tế, chi phí bảo trì giảm đáng kể. ${buildParagraph(5)}`,
        },
        {
          id: 'p-3',
          type: 'paragraph',
          content: `Đội ngũ phát triển phần mềm có thể chủ động mở rộng tính năng an toàn và bền vững. ${buildParagraph(9)}`,
        },
        {
          id: 'img-1',
          type: 'image',
          image: {
            url: '/uploads/products/clean-code-detail.jpg',
            altText: 'Mục lục chi tiết của sách Clean Code',
          },
        },
      ],
      includeAiAdvice: false,
    });

    expect(result.totalScore).toBe(100);
    expect(result.grade).toBe('EXCELLENT');
    expect(result.checklist.titleAndKeyword.score).toBe(20);
    expect(result.checklist.metaDescription.score).toBe(15);
    expect(result.checklist.sectionStructure.score).toBe(20);
    expect(result.checklist.keywordDistribution.score).toBe(15);
    expect(result.checklist.mediaOptimization.score).toBe(15);
    expect(result.checklist.semanticRelevance.score).toBe(15);
    expect(result.sectionFeedbacks).toHaveLength(0);
  });

  it('phải phát hiện lỗi thiếu altText theo đúng blockId, cảnh báo dùng nhiều H1 và nội dung quá ngắn (POOR)', async () => {
    mockAiService.computeCosineSimilarity.mockReturnValueOnce(0.3);

    const result = await service.analyzeDraft({
      title: 'Sách Mới', // Quá ngắn (< 25 ký tự) và không chứa focusKeyword
      shortDescribe: 'Mô tả quá ngắn.', // < 80 ký tự
      focusKeyword: 'Lập trình hướng đối tượng',
      albumImages: [],
      sections: [
        {
          id: 'h1-a',
          type: 'heading',
          heading: { level: 1, text: 'Tiêu đề H1 thứ nhất' },
        },
        {
          id: 'h1-b',
          type: 'heading',
          heading: { level: 1, text: 'Tiêu đề H1 thứ hai' },
        },
        {
          id: 'img-missing-alt',
          type: 'image',
          image: {
            url: '/uploads/products/oop.jpg',
            altText: '',
          },
        },
      ],
      includeAiAdvice: true,
    });

    expect(result.grade).toBe('POOR');
    expect(result.checklist.titleAndKeyword.status).toBe('FAILED');
    expect(result.checklist.metaDescription.status).toBe('FAILED');
    expect(result.checklist.semanticRelevance.score).toBe(0);

    // Phải gắn đúng cảnh báo thiếu altText vào blockId 'img-missing-alt'
    const imageFeedback = result.sectionFeedbacks.find(
      (f) => f.blockId === 'img-missing-alt',
    );
    expect(imageFeedback).toBeDefined();
    expect(imageFeedback?.field).toBe('image');

    // Phải cảnh báo việc lạm dụng nhiều thẻ H1 trong bài viết
    const h1Feedbacks = result.sectionFeedbacks.filter(
      (f) => f.blockId === 'h1-a' || f.blockId === 'h1-b',
    );
    expect(h1Feedbacks).toHaveLength(2);
    expect(mockAiService.generateSeoAuditAdvice).toHaveBeenCalled();
  });

  it('auditProductById phải chấm điểm sản phẩm và lưu bản ghi vào bảng seo_audits', async () => {
    mockProductRepository.findOne.mockResolvedValueOnce({
      id: 'prod-uuid-1',
      name: 'Thiết Kế Hệ Thống Phân Tán Hiện Đại Cho Kỹ Sư Backend',
      shortDescribe:
        'Hướng dẫn toàn diện về Thiết Kế Hệ Thống Phân Tán quy mô lớn, cân bằng tải, bộ nhớ đệm và cơ sở dữ liệu cho kỹ sư phần mềm chuyên nghiệp.',
      seoKeywords: 'Thiết Kế Hệ Thống Phân Tán, System Design, Backend',
      bookDetail: {
        version: 4,
        sections: [
          {
            id: 'sec-1',
            type: 'heading',
            heading: { level: 2, text: 'Tổng quan Thiết Kế Hệ Thống Phân Tán' },
          },
          {
            id: 'sec-2',
            type: 'paragraph',
            content: 'Nội dung giới thiệu về Thiết Kế Hệ Thống Phân Tán.',
          },
        ],
      },
      albums: [
        {
          media: {
            fileUrl: '/uploads/products/sys.jpg',
            altText: 'Bìa sách Thiết Kế Hệ Thống Phân Tán',
          },
        },
      ],
    });

    const audit = await service.auditProductById(
      'prod-uuid-1',
      { includeAiAdvice: false },
      'admin-uuid-1',
    );

    expect(audit.productId).toBe('prod-uuid-1');
    expect(audit.auditedVersion).toBe(4);
    expect(audit.focusKeyword).toBe('Thiết Kế Hệ Thống Phân Tán');
    expect(mockSeoAuditRepository.create).toHaveBeenCalled();
    expect(mockSeoAuditRepository.save).toHaveBeenCalled();
  });

  it('auditProductById phải ném NotFoundException nếu sản phẩm không tồn tại', async () => {
    mockProductRepository.findOne.mockResolvedValueOnce(null);

    await expect(service.auditProductById('non-existent-id')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('phải fallback an toàn (10/15 WARNING) khi mô hình AI generateEmbedding gặp lỗi mà không làm sập hệ thống', async () => {
    mockAiService.generateEmbedding.mockRejectedValueOnce(
      new Error('MiniLM model unavailable'),
    );

    const result = await service.analyzeDraft({
      title: 'Nhà Giả Kim - Hành Trình Theo Đuổi Vận Mệnh Của Paulo Coelho',
      shortDescribe:
        'Cuốn tiểu thuyết kinh điển Nhà Giả Kim kể về hành trình đi tìm kho báu và khám phá ý nghĩa cuộc sống của chàng chăn cừu Santiago đầy cảm hứng.',
      focusKeyword: 'Nhà Giả Kim',
      albumImages: [
        {
          url: '/uploads/products/nha-gia-kim.jpg',
          altText: 'Bìa sách Nhà Giả Kim bản tiếng Việt',
        },
      ],
      sections: [
        {
          id: 'h-1',
          type: 'heading',
          heading: { level: 2, text: 'Nội dung chính của Nhà Giả Kim' },
        },
        {
          id: 'p-1',
          type: 'paragraph',
          content:
            'Nhà Giả Kim mang thông điệp sâu sắc về ước mơ, sự kiên trì và lắng nghe trái tim trên hành trình trưởng thành của mỗi người đọc.',
        },
      ],
      includeAiAdvice: false,
    });

    expect(result.checklist.semanticRelevance.score).toBe(10);
    expect(result.checklist.semanticRelevance.status).toBe('WARNING');
    expect(result.totalScore).toBeGreaterThan(0);
  });

  describe('Thực nghiệm Before/After trên 3 mẫu sách điển hình (cho báo cáo đánh giá SEO)', () => {
    it('phải phân tách rõ 3 trạng thái: Mẫu 1 (Chưa tối ưu - POOR) -> Mẫu 2 (Nhồi nhét từ khóa > 3.5%) -> Mẫu 3 (Sau tối ưu - EXCELLENT)', async () => {
      // Mẫu 1: Chưa tối ưu (tiêu đề ngắn, thiếu từ khóa, thiếu altText, nội dung sơ sài)
      mockAiService.computeCosineSimilarity.mockReturnValueOnce(0.32);
      const poorDraft = await service.analyzeDraft({
        title: 'Sách hay nên đọc',
        shortDescribe: 'Sách rất hay và ý nghĩa.',
        focusKeyword: 'Nhà Giả Kim',
        albumImages: [],
        sections: [
          {
            id: 'p-poor',
            type: 'paragraph',
            content: 'Cuốn sách này bán rất chạy tại cửa hàng.',
          },
        ],
        includeAiAdvice: false,
      });

      // Mẫu 2: Nhồi nhét từ khóa quá mức (Keyword Stuffing > 3.5%) và lệch trọng tâm ngữ nghĩa
      mockAiService.computeCosineSimilarity.mockReturnValueOnce(0.45);
      const stuffedDraft = await service.analyzeDraft({
        title: 'Nhà Giả Kim - Mua Sách Nhà Giả Kim Chính Hãng Giá Rẻ Nhất',
        shortDescribe:
          'Mua ngay Nhà Giả Kim bản mới nhất. Nhà Giả Kim là cuốn sách hay giúp bạn hiểu về cuộc sống, đặt mua sách Nhà Giả Kim giao nhanh toàn quốc ngay hôm nay.',
        focusKeyword: 'Nhà Giả Kim',
        albumImages: [
          {
            url: '/uploads/products/nha-gia-kim.jpg',
            altText: 'Nhà Giả Kim',
          },
        ],
        sections: [
          {
            id: 'h-stuff',
            type: 'heading',
            heading: { level: 2, text: 'Giới thiệu Nhà Giả Kim' },
          },
          {
            id: 'p-stuff',
            type: 'paragraph',
            content:
              'Nhà Giả Kim Nhà Giả Kim Nhà Giả Kim Nhà Giả Kim là cuốn sách Nhà Giả Kim rất hay về Nhà Giả Kim mà ai cũng nên mua Nhà Giả Kim.',
          },
        ],
        includeAiAdvice: false,
      });

      // Mẫu 3: Sau khi tối ưu theo gợi ý SEO Audit (cân đối độ dài, cấu trúc H2/H3, mật độ từ khóa chuẩn, altText đầy đủ)
      mockAiService.computeCosineSimilarity.mockReturnValueOnce(0.76);
      const buildBalancedText = (prefix: string) =>
        Array.from(
          { length: 4 },
          (_, i) =>
            `${prefix} mang lại nhiều bài học quý giá về niềm tin, lòng dũng cảm và cách vượt qua thử thách trong hành trình trưởng thành bước ${i + 1}.`,
        ).join(' ');

      const optimizedDraft = await service.analyzeDraft({
        title: 'Nhà Giả Kim - Hành Trình Theo Đuổi Vận Mệnh Của Paulo Coelho',
        shortDescribe:
          'Cuốn tiểu thuyết kinh điển Nhà Giả Kim kể về hành trình đi tìm kho báu và khám phá ý nghĩa cuộc sống của chàng chăn cừu Santiago đầy cảm hứng.',
        focusKeyword: 'Nhà Giả Kim',
        albumImages: [
          {
            url: '/uploads/products/nha-gia-kim.jpg',
            altText: 'Bìa trước tiểu thuyết Nhà Giả Kim - Paulo Coelho',
          },
        ],
        sections: [
          {
            id: 'h-opt-1',
            type: 'heading',
            heading: { level: 2, text: 'Tổng quan tác phẩm Nhà Giả Kim' },
          },
          {
            id: 'p-opt-1',
            type: 'paragraph',
            content: `Tác phẩm Nhà Giả Kim mở ra câu chuyện giàu triết lý nhân sinh cho độc giả trẻ. ${buildBalancedText('Hành trình của Santiago')}`,
          },
          {
            id: 'h-opt-2',
            type: 'heading',
            heading: { level: 3, text: 'Thông điệp cốt lõi cho người đọc' },
          },
          {
            id: 'p-opt-2',
            type: 'paragraph',
            content: `Đọc Nhà Giả Kim giúp mỗi người học cách lắng nghe trái tim và kiên định với mục tiêu. ${buildBalancedText('Những cuộc gặp gỡ trên sa mạc')}`,
          },
          {
            id: 'p-opt-3',
            type: 'paragraph',
            content: `Ngôn ngữ giản dị kết hợp hình ảnh ẩn dụ tinh tế tạo nên sức sống bền bỉ qua nhiều thế hệ. ${buildBalancedText('Giá trị văn học kinh điển')}`,
          },
          {
            id: 'img-opt-1',
            type: 'image',
            image: {
              url: '/uploads/products/nha-gia-kim-inside.jpg',
              altText: 'Trích đoạn nổi bật trong sách Nhà Giả Kim',
            },
          },
        ],
        includeAiAdvice: false,
      });

      expect(poorDraft.grade).toBe('POOR');
      expect(
        stuffedDraft.checklist.keywordDistribution.metrics?.densityPercent,
      ).toBeGreaterThan(3.5);
      expect(stuffedDraft.checklist.keywordDistribution.status).not.toBe(
        'PASSED',
      );
      expect(optimizedDraft.grade).toBe('EXCELLENT');
      expect(optimizedDraft.totalScore).toBeGreaterThanOrEqual(90);
      expect(optimizedDraft.totalScore).toBeGreaterThan(stuffedDraft.totalScore);
      expect(stuffedDraft.totalScore).toBeGreaterThan(poorDraft.totalScore);
    });
  });

  describe('MiniLM Sliding-Window Chunking & Mean Pooling (Xử lý giới hạn 128 tokens cho bài viết dài)', () => {
    it('AiService.generateLongTextEmbedding phải chia bài viết dài (>250 từ) thành nhiều đoạn có overlap và gộp vector chuẩn hóa L2', async () => {
      const realAiService = new AiService();
      const mockVectors = [
        [1, 0, 0],
        [0, 1, 0],
        [1, 1, 0],
        [0, 0, 1],
      ];
      let callIdx = 0;
      jest
        .spyOn(realAiService, 'generateEmbedding')
        .mockImplementation(async () => {
          const vec = mockVectors[callIdx % mockVectors.length];
          callIdx += 1;
          return vec;
        });

      const longVietnameseArticle = Array.from(
        { length: 260 },
        (_, i) => `từ${i + 1}`,
      ).join(' ');

      const chunks = realAiService.splitTextIntoChunks(
        longVietnameseArticle,
        90,
        15,
        8,
      );
      expect(chunks.length).toBeGreaterThanOrEqual(3);
      // Kiểm tra có overlap giữa đoạn 1 và đoạn 2
      expect(chunks[1].startsWith('từ76 ')).toBe(true);

      const { vector, chunkCount } =
        await realAiService.generateLongTextEmbedding(longVietnameseArticle);

      expect(chunkCount).toBe(chunks.length);
      expect(vector).toHaveLength(3);
      // Vector sau Mean Pooling phải được chuẩn hóa L2 (độ dài chuẩn = 1)
      const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0));
      expect(norm).toBeCloseTo(1, 5);
    });

    it('SeoAuditService phải gọi generateLongTextEmbedding và trả về chunkCount trong semanticRelevance.metrics', async () => {
      const generateLongMock = jest.fn(async () => ({
        vector: [0.5, 0.5, 0.5],
        chunkCount: 4,
      }));
      (mockAiService as any).generateLongTextEmbedding = generateLongMock;
      mockAiService.computeCosineSimilarity.mockReturnValueOnce(0.81);

      const result = await service.analyzeDraft({
        title: 'Nhà Giả Kim - Hành Trình Theo Đuổi Vận Mệnh Của Paulo Coelho',
        shortDescribe:
          'Cuốn tiểu thuyết kinh điển Nhà Giả Kim kể về hành trình đi tìm kho báu và khám phá ý nghĩa cuộc sống của chàng chăn cừu Santiago đầy cảm hứng.',
        focusKeyword: 'Nhà Giả Kim',
        albumImages: [
          {
            url: '/uploads/products/nha-gia-kim.jpg',
            altText: 'Bìa sách Nhà Giả Kim',
          },
        ],
        sections: [
          {
            id: 'p-long',
            type: 'paragraph',
            content: Array.from(
              { length: 260 },
              (_, i) => `Nội dung phân tích Nhà Giả Kim đoạn ${i + 1}`,
            ).join(' '),
          },
        ],
        includeAiAdvice: false,
      });

      expect(generateLongMock).toHaveBeenCalledTimes(1);
      expect(result.checklist.semanticRelevance.score).toBe(15);
      expect(result.checklist.semanticRelevance.metrics?.chunkCount).toBe(4);
      delete (mockAiService as any).generateLongTextEmbedding;
    });
  });
});
