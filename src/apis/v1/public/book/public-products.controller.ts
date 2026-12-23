import {
  Controller,
  Get,
  Query,
  DefaultValuePipe,
  BadRequestException,
  ParseIntPipe,
  NotFoundException,
  Param,
  UseInterceptors,
} from '@nestjs/common';
import { ProductsService } from '@app/modules/products/products.service';
import { SearchBenchmarkService } from '@app/modules/products/benchmark/search-benchmark.service';
import { StatusProduct } from '@app/common/enums/status-product.enum';
import { CacheInterceptor, CacheTTL } from '@nestjs/cache-manager';

@Controller('products')
@UseInterceptors(CacheInterceptor)
export class PublicProductsController {
  constructor(
    private readonly productsService: ProductsService,
    private readonly searchBenchmarkService: SearchBenchmarkService,
  ) {}

  /**
   * THUẬT TOÁN A: Tìm kiếm kết hợp với Khoảng cách Euclidean (L2 Distance <->)
   * Endpoint: GET /apis/v1/products/search-a?keyword=...
   */
  @Get('search-a')
  async searchA(
    @Query('keyword') keyword: string,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
    @Query('alpha') alpha?: number,
    @Query('threshold') threshold?: number,
    @Query('normalize') normalize?: string,
    @Query('useOr') useOr?: string,
  ) {
    if (!keyword || keyword.trim() === '') {
      throw new BadRequestException('Vui lòng nhập từ khóa tìm kiếm');
    }

    const options = {
      alpha: alpha !== undefined ? Number(alpha) : undefined,
      threshold: threshold !== undefined ? Number(threshold) : undefined,
      normalizeScore:
        normalize === 'false' || normalize === '0' ? false : true,
      useOrOperator: useOr === 'true',
    };

    const safeLimit = Math.min(50, Math.max(1, limit || 10));
    const results = await this.productsService.searchHybridA(
      keyword,
      safeLimit,
      options,
    );

    return {
      message: 'Tìm kiếm thành công',
      data: {
        keyword: keyword,
        algorithm: 'A (L2 Euclidean Distance)',
        parameters: {
          alpha: options.alpha ?? 0.7,
          ftsWeight: Number((1 - (options.alpha ?? 0.7)).toFixed(2)),
          threshold: options.threshold ?? 1.15,
          normalizeScore: options.normalizeScore,
          useOrOperator: options.useOrOperator,
        },
        results: results,
        totalRetrieved: results.length,
      },
    };
  }

  /**
   * TÌM KIẾM SÁCH CHÍNH THỨC (DUAL-ADAPTIVE HYBRID SEARCH - KẾT HỢP FTS VÀ AI VECTOR)
   * Cấu hình tối ưu: Alpha = 0.70, Threshold = 0.65, minScore = 0.30, normalizeScore = true, distanceMetric = ADAPTIVE
   * Endpoint: GET /apis/v1/products/search?keyword=...
   */
  @Get('search')
  async search(
    @Query('keyword') keyword: string,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
    @Query('alpha') alpha?: number,
    @Query('threshold') threshold?: number,
    @Query('normalize') normalize?: string,
    @Query('useOr') useOr?: string,
    @Query('distanceMetric')
    distanceMetric?: 'COSINE' | 'L2' | 'ADAPTIVE',
  ) {
    if (!keyword || keyword.trim() === '') {
      throw new BadRequestException('Vui lòng nhập từ khóa tìm kiếm');
    }

    const validMetrics = ['COSINE', 'L2', 'ADAPTIVE'] as const;
    const normalizedMetric =
      distanceMetric &&
      validMetrics.includes(distanceMetric.toUpperCase() as any)
        ? (distanceMetric.toUpperCase() as 'COSINE' | 'L2' | 'ADAPTIVE')
        : 'COSINE';

    const options = {
      alpha: alpha !== undefined ? Number(alpha) : undefined,
      threshold: threshold !== undefined ? Number(threshold) : undefined,
      normalizeScore:
        normalize === 'false' || normalize === '0' ? false : true,
      useOrOperator: useOr === 'true',
      distanceMetric: normalizedMetric,
    };

    const safeLimit = Math.min(50, Math.max(1, limit || 10));
    const results = await this.productsService.searchHybridB(
      keyword,
      safeLimit,
      options,
    );

    return {
      message: 'Tìm kiếm thành công',
      data: {
        keyword: keyword,
        algorithm: 'Dual-Adaptive Hybrid Search (PostgreSQL FTS + MiniLM Vector AI)',
        parameters: {
          alpha: options.alpha ?? 0.7,
          ftsWeight: Number((1 - (options.alpha ?? 0.7)).toFixed(2)),
          threshold: options.threshold ?? 0.65,
          normalizeScore: options.normalizeScore,
          useOrOperator: options.useOrOperator,
          distanceMetric: options.distanceMetric,
        },
        results: results,
        totalRetrieved: results.length,
      },
    };
  }

  // Alias search-b để đảm bảo tương thích ngược nếu Frontend đang gọi
  @Get('search-b')
  async searchB(
    @Query('keyword') keyword: string,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
    @Query('alpha') alpha?: number,
    @Query('threshold') threshold?: number,
    @Query('normalize') normalize?: string,
    @Query('useOr') useOr?: string,
    @Query('distanceMetric')
    distanceMetric?: 'COSINE' | 'L2' | 'ADAPTIVE',
  ) {
    return this.search(
      keyword,
      limit,
      alpha,
      threshold,
      normalize,
      useOr,
      distanceMetric,
    );
  }

  /**
   * So sánh trực quan 6 Kịch bản kiểm thử
   * Endpoint: GET /apis/v1/products/benchmark/scenarios?algorithm=B
   */
  @Get('benchmark/scenarios')
  @CacheTTL(0)
  async run5Scenarios(
    @Query('algorithm') algorithm: 'A' | 'B' = 'B',
    @Query('threshold') threshold?: number,
    @Query('normalize') normalize?: string,
  ) {
    const options = {
      threshold: threshold !== undefined ? Number(threshold) : undefined,
      normalizeScore:
        normalize === 'true' || normalize === '1'
          ? true
          : normalize === 'false' || normalize === '0'
            ? false
            : undefined,
    };
    const result = await this.searchBenchmarkService.run5Scenarios(
      algorithm,
      options,
    );

    return {
      message: `So sánh 6 Kịch bản kiểm thử thuật toán ${algorithm} hoàn tất`,
      data: result,
    };
  }

  /**
   * So sánh 5 Cấp độ bộ lọc ngưỡng
   * Endpoint: GET /apis/v1/products/benchmark/thresholds?algorithm=B
   */
  @Get('benchmark/thresholds')
  @CacheTTL(0)
  async runThresholdBenchmark(
    @Query('algorithm') algorithm: 'A' | 'B' = 'B',
    @Query('alpha') alpha?: number,
    @Query('normalize') normalize?: string,
  ) {
    const normalizeScore =
      normalize === 'true' || normalize === '1'
        ? true
        : normalize === 'false' || normalize === '0'
          ? false
          : undefined;
    const result = await this.searchBenchmarkService.runThresholdBenchmark(
      algorithm,
      alpha !== undefined ? Number(alpha) : undefined,
      normalizeScore,
    );

    return {
      message: `Đánh giá 5 cấp độ bộ lọc ngưỡng thuật toán ${algorithm} hoàn tất`,
      data: result,
    };
  }

  /**
   * SO SÁNH MA TRẬN 4 TỶ LỆ LAI (80-20, 70-30, 60-40, 50-50) VÀ BỘ LỌC NGƯỠNG
   * Endpoint: GET /apis/v1/products/benchmark/compare-ratios
   * Query params:
   *  - algorithm: 'A' | 'B' (mặc định 'B')
   *  - alphas: chuỗi cách nhau bởi dấu phẩy, vd: "0.8,0.7,0.6,0.5"
   *  - thresholds: chuỗi cách nhau bởi dấu phẩy, vd: "0.55,0.60,0.65,0.70"
   *  - minScores: chuỗi cách nhau bởi dấu phẩy, vd: "0.20,0.25,0.30"
   *  - normalize: 'true' | 'false' | 'both' (mặc định 'both' để kiểm thử cả hai)
   */
  @Get('benchmark/compare-ratios')
  @CacheTTL(0)
  async compareRatios(
    @Query('algorithm') algorithm: 'A' | 'B' = 'B',
    @Query('alphas') alphas?: string,
    @Query('thresholds') thresholds?: string,
    @Query('minScores') minScores?: string,
    @Query('normalize') normalize?: string,
  ) {
    const parsedAlphas = alphas
      ? alphas
          .split(',')
          .map((v) => Number(v.trim()))
          .filter((v) => !isNaN(v))
      : undefined;

    const parsedThresholds = thresholds
      ? thresholds
          .split(',')
          .map((v) => Number(v.trim()))
          .filter((v) => !isNaN(v))
      : undefined;

    const parsedMinScores = minScores
      ? minScores
          .split(',')
          .map((v) => Number(v.trim()))
          .filter((v) => !isNaN(v))
      : undefined;

    const normalizeScores =
      normalize === 'true' || normalize === '1'
        ? [true]
        : normalize === 'false' || normalize === '0'
          ? [false]
          : [false, true];

    const result = await this.searchBenchmarkService.compareRatiosAndThresholds(
      algorithm,
      {
        alphas: parsedAlphas,
        thresholds: parsedThresholds,
        minScores: parsedMinScores,
        normalizeScores,
      },
    );

    return {
      message: `So sánh ma trận 4 tỷ lệ lai (80-20, 70-30, 60-40, 50-50) cùng bộ lọc ngưỡng thuật toán ${algorithm} hoàn tất`,
      data: result,
    };
  }

  /**
   * GRID SEARCH TỰ ĐỘNG QUÉT TOÀN BỘ LƯỚI THAM SỐ
   * Endpoint: GET /apis/v1/products/benchmark/grid-search?algorithm=B
   */
  @Get('benchmark/grid-search')
  @CacheTTL(0)
  async runGridSearch(@Query('algorithm') algorithm: 'A' | 'B' = 'B') {
    const result = await this.searchBenchmarkService.runGridSearch(algorithm);
    return {
      message: `Chạy Grid Search thuật toán ${algorithm} hoàn tất`,
      data: result,
    };
  }

  /**
   * ĐÁNH GIÁ TOÀN DIỆN THEO CHUẨN QUỐC TẾ INFORMATION RETRIEVAL (Hit@K, MRR@5, NDCG@5, Precision@5, Recall@5, TNR)
   * KÈM DÒ TÌM TỶ LỆ % AI - % FTS TỐI ƯU VÀ BIÊN ĐỘ MIN - MAX CỦA NGƯỠNG (THRESHOLD & MIN SCORE)
   * Endpoint: GET /apis/v1/products/benchmark/ir-evaluation?algorithm=B
   */
  @Get('benchmark/ir-evaluation')
  @CacheTTL(0)
  async runIrEvaluation(@Query('algorithm') algorithm: 'A' | 'B' = 'B') {
    const result =
      await this.searchBenchmarkService.runIrParameterTuningExperiment(
        algorithm,
      );
    return {
      message: `Đánh giá thực nghiệm chuẩn Information Retrieval (Hit@K, MRR@5, NDCG@5, Precision, Recall, TNR) cho thuật toán ${algorithm} hoàn tất`,
      data: result,
    };
  }

  /**
   * ĐỐI SÁNH GIẢI THUẬT KHOẢNG CÁCH VECTOR: COSINE (<=>) VS L2 (<->) VS DUAL-ADAPTIVE
   * Endpoint: GET /apis/v1/products/benchmark/distance-comparison
   */
  @Get('benchmark/distance-comparison')
  @CacheTTL(0)
  async runDistanceComparison(
    @Query('alpha') alpha?: number,
    @Query('threshold') threshold?: number,
    @Query('minScore') minScore?: number,
  ) {
    const result =
      await this.searchBenchmarkService.runDistanceMetricComparisonExperiment({
        alpha: alpha !== undefined ? Number(alpha) : undefined,
        threshold: threshold !== undefined ? Number(threshold) : undefined,
        minScore: minScore !== undefined ? Number(minScore) : undefined,
      });
    return {
      message:
        'Thực nghiệm đối sánh giải thuật khoảng cách Vector (Cosine vs L2 vs Dual-Adaptive) hoàn tất',
      data: result,
    };
  }

  /**
   * CHỨNG MINH TOÀN DIỆN: TRUYỀN THỐNG (THUẦN FTS, THUẦN AI) VS HYBRID 70-30 & DUAL-ADAPTIVE (30 TEST CASES)
   * Endpoint: GET /apis/v1/products/benchmark/hybrid-proof
   */
  @Get('benchmark/hybrid-proof')
  @CacheTTL(0)
  async runHybridProof(
    @Query('threshold') threshold?: number,
    @Query('minScore') minScore?: number,
    @Query('split') split?: 'DEV' | 'TEST' | 'ALL',
  ) {
    const normalizedSplit =
      split && ['DEV', 'TEST', 'ALL'].includes(split.toUpperCase())
        ? (split.toUpperCase() as 'DEV' | 'TEST' | 'ALL')
        : 'ALL';
    const result =
      await this.searchBenchmarkService.runHybridVsTraditionalProofExperiment({
        threshold: threshold !== undefined ? Number(threshold) : undefined,
        minScore: minScore !== undefined ? Number(minScore) : undefined,
        split: normalizedSplit,
      });
    return {
      message:
        'Thực nghiệm chứng minh Hybrid 70-30 & Dual-Adaptive vượt trội Truyền thống (Thuần FTS & Thuần AI) hoàn tất',
      data: result,
    };
  }

  @Get()
  // @CacheTTL(300000)
  async findAll(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
    @Query('keyword') keyword?: string,
    @Query('categoryId') categoryId?: string,
    @Query('authorId') authorId?: string,
    @Query('orderBy') orderBy?: string,
    @Query('sort') sort?: 'ASC' | 'DESC',
  ) {
    const result = await this.productsService.fetchProductsWithQuery(
      page,
      limit,
      {
        keyword,
        categoryId,
        authorId,
        status: StatusProduct.ACTIVE + '',
        isVerified: 'true',
        orderBy,
        sort,
      },
    );

    // Giả sử hàm paginate trả về object có thuộc tính 'data' chứa mảng records
    return {
      ...result,
      data: result.data.map((product) =>
        this.productsService.mapProductToPublicResponse(product),
      ),
    };
  }

  @Get('cart-items')
  @CacheTTL(15000)
  async getCartItems(@Query('ids') ids: string) {
    if (!ids) {
      return { validProducts: [], unavailableIds: [] };
    }

    const productIds = ids.split(',').map((id) => id.trim());
    const result = await this.productsService.getProductsForCart(productIds);

    return {
      message:
        result.unavailableIds.length > 0
          ? 'Một số sản phẩm trong giỏ hàng không còn tồn tại hoặc đã ngừng kinh doanh'
          : 'Lấy dữ liệu giỏ hàng thành công',
      data: {
        validProducts: result.validProducts,
        unavailableIds: result.unavailableIds,
      },
    };
  }

  @Get(':slug')
  @CacheTTL(600000)
  async findOneBySlug(@Param('slug') slug: string) {
    const product = await this.productsService.findOneBy(
      { slug: slug, status: StatusProduct.ACTIVE, isVerified: true },
      {
        categories: true,
        authors: { avatar: true },
        albums: { media: true },
        bookDetail: true,
        reviews: {
          user: { userDetail: true },
        },
      },
    );

    if (!product) throw new NotFoundException('Không tìm thấy sản phẩm này');

    // Ép sang DTO Chi tiết (Full thông tin)
    return this.productsService.mapProductToPublicResponse(product);
  }

  @Get('id/:id')
  @CacheTTL(600000)
  async findOneById(@Param('id') id: string) {
    const product = await this.productsService.findOneBy(
      { id: id, status: StatusProduct.ACTIVE, isVerified: true },
      {
        categories: true,
        authors: { avatar: true },
        albums: { media: true },
        bookDetail: true,
        reviews: {
          user: { userDetail: true },
        },
      },
    );

    if (!product) throw new NotFoundException('Không tìm thấy sản phẩm này');

    return this.productsService.mapProductToPublicResponse(product);
  }
}
