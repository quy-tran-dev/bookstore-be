import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ILike, In, Repository } from 'typeorm';
import { ProductsService } from '../products/products.service';
import { Product } from '../products/entities/product.entity';
import { Order } from '../orders/entities/order.entity';
import { OrderStatus } from '@app/common/enums/order-status.enum';
import { RecommendationsService } from '../recommendations/recommendations.service';
import {
  ChatCartItem,
  ChatOrderStatusCounts,
  ChatOrderSummary,
  ChatSuggestedProduct,
  StorePolicyTopic,
  ToolExecutionOutcome,
} from './interfaces/chat-assistant.interface';
import {
  BOOKSTORE_STORE_POLICIES,
  BOOKSTORE_UNSUPPORTED_POLICY_REPLY,
  CHAT_ASSISTANT_REPLIES,
} from './constants/chat-assistant.constant';
import { SectionBlock } from '../products/interfaces/section.interface';

@Injectable()
export class ChatToolsService {
  private readonly logger = new Logger(ChatToolsService.name);

  constructor(
    private readonly productsService: ProductsService,
    @InjectRepository(Product)
    private readonly productRepository: Repository<Product>,
    @InjectRepository(Order)
    private readonly orderRepository: Repository<Order>,
    @Optional()
    private readonly recommendationsService?: RecommendationsService,
  ) {}

  /**
   * TOOL 1: Tìm kiếm và gợi ý sách theo nhu cầu khách hàng (sử dụng Hybrid Search B: Cosine Vector + FTS).
   * Kết hợp lọc theo khoảng giá (minPrice / maxPrice) nếu khách đề cập ngân sách.
   */
  async executeSearchBooks(args: {
    query: string;
    minPrice?: number;
    maxPrice?: number;
    limit?: number;
  }): Promise<ToolExecutionOutcome> {
    const searchQuery = (args.query || '').trim();
    const limit = Math.min(5, Math.max(1, Number(args.limit || 5)));

    if (!searchQuery) {
      return {
        toolName: 'searchBooksTool',
        toolOutputText:
          'Bạn đang muốn tìm sách về chủ đề, tác giả hay thể loại nào để mình gợi ý chính xác nhất nhỉ?',
        suggestedProducts: [],
      };
    }

    try {
      const isBestsellerAsk =
        /(bán chạy|nổi bật|bestseller|best seller|hot nhất|đáng đọc|gợi ý sách hay|phổ biến)/i.test(
          searchQuery,
        );

      let suggestedProducts: ChatSuggestedProduct[] = [];
      let isZeroFallback = false;

      if (isBestsellerAsk && this.productRepository) {
        suggestedProducts = await this.fetchBestsellingFallback(
          limit,
          args.minPrice,
          args.maxPrice,
        );
      }

      if (suggestedProducts.length === 0 && this.productsService) {
        // Gọi thuật toán Hybrid Search B (70% ngữ nghĩa MiniLM + 30% Full-Text Search)
        const rawResults = await this.productsService.searchHybridB(
          searchQuery,
          10,
          {
            alpha: 0.7,
            threshold: 0.65,
            minScore: 0.3,
            useOrOperator: true,
            distanceMetric: 'ADAPTIVE',
          },
        );

        // Áp dụng bộ lọc khoảng giá nếu khách hàng có yêu cầu (ví dụ: "sách dưới 150000")
        const filtered = (rawResults || []).filter((item: any) => {
          if (!item) return false;
          const effectivePrice = Number(item.finalPrice || item.price || 0);
          if (
            args.minPrice !== undefined &&
            Number(args.minPrice) > 0 &&
            effectivePrice < Number(args.minPrice)
          ) {
            return false;
          }
          if (
            args.maxPrice !== undefined &&
            Number(args.maxPrice) > 0 &&
            effectivePrice > Number(args.maxPrice)
          ) {
            return false;
          }
          return true;
        });

        suggestedProducts = filtered.slice(0, limit).map((b: any) => ({
          id: b.id,
          name: b.name,
          slug: b.slug,
          price: Number(b.price || 0),
          finalPrice: Number(b.finalPrice || b.price || 0),
          shortDescribe: b.shortDescribe || '',
          stockQuantity: Number(b.stockQuantity || 0),
          soldCount: Number(b.soldCount || 0),
          thumbnailUrl: b.albums?.[0]?.url || null,
          categories: b.categories?.map((c: any) => c.name) || [],
          authors: b.authors?.map((a: any) => a.name) || [],
        }));
      }

      // Chống ngõ cụt (Zero-Result Fallback): Nếu tìm theo từ khóa cụ thể không có, gợi ý top sách bán chạy nhất
      if (suggestedProducts.length === 0 && this.productRepository) {
        const fallbackBooks = await this.fetchBestsellingFallback(
          3,
          args.minPrice,
          args.maxPrice,
        );
        if (fallbackBooks.length > 0) {
          suggestedProducts = fallbackBooks;
          isZeroFallback = true;
        }
      }

      if (suggestedProducts.length === 0) {
        return {
          toolName: 'searchBooksTool',
          toolOutputText: `Mình chưa tìm thấy cuốn sách nào phù hợp với yêu cầu "${searchQuery}"${
            args.maxPrice
              ? ` trong tầm giá dưới ${args.maxPrice.toLocaleString('vi-VN')}đ`
              : ''
          }. Bạn thử nới rộng tầm giá hoặc nhắn mình một chủ đề khác nhé!`,
          suggestedProducts: [],
        };
      }

      // Tạo văn bản ngữ cảnh gọn gàng gửi cho mô hình AI để tổng hợp câu trả lời (chống bịa sách)
      const summaryLines = suggestedProducts.map(
        (p, idx) =>
          `${idx + 1}. Tên sách: "${p.name}" (Slug: ${p.slug}) | Giá bán: ${p.finalPrice.toLocaleString('vi-VN')}đ | Tồn kho: ${
            p.stockQuantity > 0 ? `Còn ${p.stockQuantity} cuốn` : 'Tạm hết hàng'
          } | Tác giả: ${p.authors?.join(', ') || 'Đang cập nhật'} | Mô tả ngắn: ${
            p.shortDescribe || 'Không có'
          }`,
      );

      const headerLine = isZeroFallback
        ? `Hiện tại kho chưa có cuốn sách nào khớp chính xác với "${searchQuery}", nhưng dưới đây là ${suggestedProducts.length} đầu sách bán chạy nổi bật để bạn tham khảo:`
        : `Danh sách ${suggestedProducts.length} cuốn sách thực tế tìm thấy trong cửa hàng:`;

      return {
        toolName: 'searchBooksTool',
        toolOutputText: `${headerLine}\n${summaryLines.join('\n')}`,
        suggestedProducts,
      };
    } catch (error: any) {
      this.logger.error(
        `Lỗi khi thực thi searchBooksTool: ${error?.message || error}`,
      );
      return {
        toolName: 'searchBooksTool',
        toolOutputText: 'Hệ thống tìm kiếm sách đang bận một chút, bạn vui lòng thử lại sau giây lát nhé.',
        suggestedProducts: [],
      };
    }
  }

  /**
   * Lấy danh sách các đầu sách bán chạy nhất còn hàng làm phương án gợi ý mở đầu hoặc chống ngõ cụt (Zero-Result Fallback)
   */
  private async fetchBestsellingFallback(
    limit: number,
    minPrice?: number,
    maxPrice?: number,
  ): Promise<ChatSuggestedProduct[]> {
    if (!this.productRepository) return [];
    const products = await this.productRepository.find({
      where: { status: 1, isVerified: true },
      select: {
        id: true,
        name: true,
        slug: true,
        price: true,
        finalPrice: true,
        shortDescribe: true,
        stockQuantity: true,
        soldCount: true,
      },
      relations: {
        categories: true,
        authors: true,
        albums: { media: true },
      },
      order: { soldCount: 'DESC' },
      take: 20,
    });

    return (products || [])
      .filter((p) => {
        if (!p || Number(p.stockQuantity || 0) <= 0) return false;
        const effectivePrice = Number(p.finalPrice || p.price || 0);
        if (minPrice !== undefined && minPrice > 0 && effectivePrice < minPrice) {
          return false;
        }
        if (maxPrice !== undefined && maxPrice > 0 && effectivePrice > maxPrice) {
          return false;
        }
        return true;
      })
      .slice(0, limit)
      .map((p) => ({
        id: p.id,
        name: p.name || '',
        slug: p.slug || '',
        price: Number(p.price || 0),
        finalPrice: Number(p.finalPrice || p.price || 0),
        shortDescribe: p.shortDescribe || '',
        stockQuantity: Number(p.stockQuantity || 0),
        soldCount: Number(p.soldCount || 0),
        thumbnailUrl: p.albums?.[0]?.media?.fileUrl || null,
        categories: p.categories?.map((c) => c.name || '') || [],
        authors: p.authors?.map((a) => a.name || '') || [],
      }));
  }

  /**
   * TOOL 2: Tra cứu thông tin chi tiết của một cuốn sách cụ thể (bao gồm thông số xuất bản và nội dung SectionBlock[]).
   */
  async executeGetBookDetail(args: {
    slugOrName: string;
  }): Promise<ToolExecutionOutcome> {
    const keyword = (args.slugOrName || '').trim();
    if (!keyword) {
      return {
        toolName: 'getBookDetailTool',
        toolOutputText: 'Chưa xác định được tên sách hoặc đường dẫn sách cần xem chi tiết.',
        suggestedProducts: [],
      };
    }

    try {
      // 1. Ưu tiên tìm theo slug chính xác hoặc tên sách gần giống (chỉ select các cột công khai, tuyệt đối không lấy cột cost giá vốn)
      let product = await this.productRepository.findOne({
        where: [
          { slug: keyword, status: 1, isVerified: true },
          { name: ILike(`%${keyword}%`), status: 1, isVerified: true },
        ],
        select: {
          id: true,
          name: true,
          slug: true,
          price: true,
          finalPrice: true,
          shortDescribe: true,
          stockQuantity: true,
          soldCount: true,
        },
        relations: {
          bookDetail: true,
          categories: true,
          authors: true,
          albums: { media: true },
        },
      });

      // 2. Nếu không khớp trực tiếp, dùng Hybrid Search để tìm cuốn sát nghĩa nhất
      if (!product) {
        const hybridMatches = await this.productsService.searchHybridB(
          keyword,
          1,
          {
            alpha: 0.7,
            threshold: 0.65,
            minScore: 0.3,
            distanceMetric: 'ADAPTIVE',
          },
        );
        if (hybridMatches && hybridMatches.length > 0 && hybridMatches[0]) {
          product = await this.productRepository.findOne({
            where: { id: hybridMatches[0].id },
            select: {
              id: true,
              name: true,
              slug: true,
              price: true,
              finalPrice: true,
              shortDescribe: true,
              stockQuantity: true,
              soldCount: true,
            },
            relations: {
              bookDetail: true,
              categories: true,
              authors: true,
              albums: { media: true },
            },
          });
        }
      }

      if (!product) {
        return {
          toolName: 'getBookDetailTool',
          toolOutputText: `Không tìm thấy cuốn sách "${keyword}" trong cửa hàng.`,
          suggestedProducts: [],
        };
      }

      // Trích xuất nội dung bài viết từ danh sách SectionBlock[] (hoặc fallback sang describe cũ)
      const sectionPreview = this.extractSectionSummary(
        product.bookDetail?.sections,
        product.bookDetail?.describe,
      );

      const suggestedProduct: ChatSuggestedProduct = {
        id: product.id,
        name: product.name || '',
        slug: product.slug || '',
        price: Number(product.price || 0),
        finalPrice: Number(product.finalPrice || product.price || 0),
        shortDescribe: product.shortDescribe || '',
        stockQuantity: Number(product.stockQuantity || 0),
        soldCount: Number(product.soldCount || 0),
        thumbnailUrl: product.albums?.[0]?.media?.fileUrl || null,
        categories: product.categories?.map((c) => c.name || '') || [],
        authors: product.authors?.map((a) => a.name || '') || [],
      };

      const detailText = [
        `Tên sách: "${product.name}" (Slug: ${product.slug})`,
        `Giá bán: ${suggestedProduct.finalPrice.toLocaleString('vi-VN')}đ (Giá gốc: ${suggestedProduct.price.toLocaleString('vi-VN')}đ)`,
        `Tình trạng kho: ${suggestedProduct.stockQuantity > 0 ? `Còn ${suggestedProduct.stockQuantity} cuốn` : 'Tạm hết hàng'}`,
        `Tác giả: ${suggestedProduct.authors?.join(', ') || 'Đang cập nhật'}`,
        `Danh mục: ${suggestedProduct.categories?.join(', ') || 'Đang cập nhật'}`,
        `Nhà xuất bản: ${product.bookDetail?.publisher || 'Đang cập nhật'} | Năm XB: ${product.bookDetail?.publishYear || 'Đang cập nhật'}`,
        `Định dạng: ${product.bookDetail?.format || 'Bìa mềm'} | Số trang: ${product.bookDetail?.pageCount || 'Đang cập nhật'}`,
        `Mô tả ngắn: ${product.shortDescribe || 'Không có'}`,
        `Nội dung chi tiết: ${sectionPreview}`,
      ].join('\n');

      return {
        toolName: 'getBookDetailTool',
        toolOutputText: detailText,
        suggestedProducts: [suggestedProduct],
      };
    } catch (error: any) {
      this.logger.error(
        `Lỗi khi thực thi getBookDetailTool: ${error?.message || error}`,
      );
      return {
        toolName: 'getBookDetailTool',
        toolOutputText: 'Không thể truy xuất thông tin chi tiết sách lúc này.',
        suggestedProducts: [],
      };
    }
  }

  /**
   * TOOL 3: Tra cứu trạng thái đơn hàng cho khách hàng.
   * Bảo mật & Tối ưu E-commerce:
   * - Nếu khách đã đăng nhập (có currentUserId):
   *   + Hỗ trợ lọc theo trạng thái (PENDING, CONFIRMED, SHIPPING, COMPLETED, CANCELLED).
   *   + Mặc định ưu tiên hiển thị 3 đơn đang xử lý (Đang giao -> Đã xác nhận -> Chờ xác nhận) kèm thống kê số lượng từng trạng thái.
   * - Nếu khách chưa đăng nhập: Bắt buộc phải cung cấp đúng mã đơn hàng (ví dụ: ORD-123456-789).
   */
  async executeTrackOrder(
    args: { orderCode?: string; status?: string },
    currentUserId?: string,
  ): Promise<ToolExecutionOutcome> {
    const cleanCode = (args.orderCode || '').trim().toUpperCase();
    const rawStatus = (args.status || '').trim().toUpperCase();
    const validStatuses = new Set<string>(Object.values(OrderStatus));
    const requestedStatus = validStatuses.has(rawStatus)
      ? (rawStatus as OrderStatus)
      : undefined;

    try {
      let orders: Order[] = [];
      let orderStatusCounts: ChatOrderStatusCounts | null = null;
      let appliedOrderStatusFilter: string | null = requestedStatus || null;

      if (cleanCode) {
        // Tìm theo mã đơn hàng cụ thể (chỉ select các trường công khai, tuyệt đối không lấy noteAdmin hoặc thông tin nhạy cảm)
        const whereCondition: any = { code: cleanCode };
        if (currentUserId) {
          whereCondition.user = { id: currentUserId };
        }
        const found = await this.orderRepository.findOne({
          where: whereCondition,
          select: {
            id: true,
            code: true,
            status: true,
            paymentMethod: true,
            paymentStatus: true,
            finalAmount: true,
            createdAt: true,
          },
          relations: { items: true },
        });
        if (found) orders = [found];
      } else if (currentUserId) {
        // 1. Thống kê số lượng đơn theo từng trạng thái của khách hàng
        orderStatusCounts = await this.getOrderStatusCounts(currentUserId);

        const orderSelect = {
          id: true,
          code: true,
          status: true,
          paymentMethod: true,
          paymentStatus: true,
          finalAmount: true,
          createdAt: true,
        } as const;

        if (requestedStatus) {
          // 2A. Nếu khách yêu cầu lọc đúng một trạng thái cụ thể (VD: Đang giao, Đã hủy...)
          orders = await this.orderRepository.find({
            where: { user: { id: currentUserId }, status: requestedStatus },
            select: orderSelect,
            relations: { items: true },
            order: { createdAt: 'DESC' },
            take: 3,
          });
        } else {
          // 2B. Mặc định: Ưu tiên đơn hàng đang xử lý (SHIPPING -> CONFIRMED -> PENDING)
          appliedOrderStatusFilter = 'ACTIVE';
          const activeOrders = await this.orderRepository.find({
            where: {
              user: { id: currentUserId },
              status: In([
                OrderStatus.SHIPPING,
                OrderStatus.CONFIRMED,
                OrderStatus.PENDING,
              ]),
            },
            select: orderSelect,
            relations: { items: true },
            order: { createdAt: 'DESC' },
            take: 15,
          });

          const priorityRank: Record<string, number> = {
            [OrderStatus.SHIPPING]: 0,
            [OrderStatus.CONFIRMED]: 1,
            [OrderStatus.PENDING]: 2,
          };

          activeOrders.sort((a, b) => {
            const rankDiff =
              (priorityRank[a.status || ''] ?? 9) -
              (priorityRank[b.status || ''] ?? 9);
            if (rankDiff !== 0) return rankDiff;
            const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
            const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
            return timeB - timeA;
          });

          orders = activeOrders.slice(0, 3);

          // Nếu không có đơn nào đang chạy mới fallback về 3 đơn gần nhất (Hoàn thành / Đã hủy)
          if (orders.length === 0) {
            appliedOrderStatusFilter = 'RECENT';
            orders = await this.orderRepository.find({
              where: { user: { id: currentUserId } },
              select: orderSelect,
              relations: { items: true },
              order: { createdAt: 'DESC' },
              take: 3,
            });
          }
        }
      } else {
        return {
          toolName: 'trackOrderTool',
          toolOutputText: CHAT_ASSISTANT_REPLIES.ASK_ORDER_CODE,
          referencedOrders: [],
          orderStatusCounts: null,
          appliedOrderStatusFilter: null,
        };
      }

      if (orders.length === 0) {
        const emptyText = cleanCode
          ? `Mình chưa tìm thấy đơn hàng nào có mã "${cleanCode}"${currentUserId ? ' trong tài khoản của bạn' : ''}. Bạn vui lòng kiểm tra lại mã đơn (dạng \`ORD-XXXXXX-XXX\`) giúp mình nhé!`
          : requestedStatus
            ? `Bạn hiện không có đơn hàng nào ở trạng thái **${this.translateOrderStatus(requestedStatus)}**. Bạn có thể chọn nhóm trạng thái khác bên dưới để xem nhé!`
            : 'Tài khoản của bạn hiện chưa có đơn hàng nào tại Bookstore. Bạn có muốn mình gợi ý một vài đầu sách hay để đặt thử không?';

        return {
          toolName: 'trackOrderTool',
          toolOutputText: emptyText,
          referencedOrders: [],
          orderStatusCounts,
          appliedOrderStatusFilter,
        };
      }

      const referencedOrders: ChatOrderSummary[] = orders.map((o) => ({
        id: o.id,
        code: o.code || '',
        status: o.status,
        statusLabel: this.translateOrderStatus(o.status),
        paymentMethod: o.paymentMethod,
        paymentStatus: o.paymentStatus,
        finalAmount: Number(o.finalAmount || 0),
        createdAt: o.createdAt,
        items:
          o.items?.map((item) => ({
            productName: item.productName || 'Sách',
            quantity: Number(item.quantity || 1),
            unitPrice: Number(item.unitPrice || 0),
            totalPrice: Number(item.totalPrice || 0),
          })) || [],
      }));

      const orderLines = referencedOrders.map((o, idx) => {
        const itemNames = o.items
          .map((i) => `${i.productName} (x${i.quantity})`)
          .join(', ');
        return `${idx + 1}. Mã đơn: ${o.code} | Trạng thái: ${o.statusLabel} | Thanh toán: ${o.paymentMethod} (${o.paymentStatus}) | Tổng tiền: ${o.finalAmount.toLocaleString('vi-VN')}đ | Sản phẩm: ${itemNames}`;
      });

      let contextHeader = 'Thông tin đơn hàng tra cứu được:';
      if (orderStatusCounts) {
        const overviewParts = [
          orderStatusCounts.SHIPPING > 0
            ? `${orderStatusCounts.SHIPPING} Đang giao`
            : null,
          orderStatusCounts.CONFIRMED > 0
            ? `${orderStatusCounts.CONFIRMED} Đã xác nhận`
            : null,
          orderStatusCounts.PENDING > 0
            ? `${orderStatusCounts.PENDING} Chờ xác nhận`
            : null,
          orderStatusCounts.COMPLETED > 0
            ? `${orderStatusCounts.COMPLETED} Hoàn thành`
            : null,
          orderStatusCounts.CANCELLED > 0
            ? `${orderStatusCounts.CANCELLED} Đã hủy`
            : null,
        ].filter(Boolean);

        const scopeDesc = requestedStatus
          ? `Dưới đây là ${referencedOrders.length} đơn hàng mới nhất ở trạng thái **${this.translateOrderStatus(requestedStatus)}**`
          : appliedOrderStatusFilter === 'ACTIVE'
            ? `Dưới đây là ${referencedOrders.length} đơn hàng **đang xử lý** ưu tiên mới nhất`
            : `Dưới đây là ${referencedOrders.length} đơn hàng gần nhất`;

        contextHeader = `Tổng quan tài khoản hiện có (${orderStatusCounts.TOTAL} đơn: ${overviewParts.join(', ')}).\n${scopeDesc}:`;
      }

      return {
        toolName: 'trackOrderTool',
        toolOutputText: `${contextHeader}\n${orderLines.join('\n')}`,
        referencedOrders,
        orderStatusCounts,
        appliedOrderStatusFilter,
      };
    } catch (error: any) {
      this.logger.error(
        `Lỗi khi thực thi trackOrderTool: ${error?.message || error}`,
      );
      return {
        toolName: 'trackOrderTool',
        toolOutputText: 'Không thể tra cứu đơn hàng ngay lúc này, vui lòng thử lại sau.',
        referencedOrders: [],
        orderStatusCounts: null,
        appliedOrderStatusFilter: null,
      };
    }
  }

  private async getOrderStatusCounts(
    userId: string,
  ): Promise<ChatOrderStatusCounts> {
    const counts: ChatOrderStatusCounts = {
      PENDING: 0,
      CONFIRMED: 0,
      SHIPPING: 0,
      COMPLETED: 0,
      CANCELLED: 0,
      REFUNDED: 0,
      TOTAL: 0,
    };
    const rows = await this.orderRepository
      .createQueryBuilder('order')
      .innerJoin('order.user', 'u')
      .select('order.status', 'status')
      .addSelect('COUNT(order.id)', 'cnt')
      .where('u.id = :userId', { userId })
      .groupBy('order.status')
      .getRawMany();

    for (const r of rows) {
      const st = String(r.status || '').toUpperCase();
      const cnt = Number(r.cnt || 0);
      if (st in counts && st !== 'TOTAL') {
        (counts as any)[st] = cnt;
      }
      counts.TOTAL += cnt;
    }
    return counts;
  }

  /**
   * TOOL 4: Chuẩn bị danh sách sách khách muốn thêm vào giỏ hàng nhanh (Bước 1: Kiểm tra tồn kho & Hỏi xác nhận lại).
   * Nhận mảng { slugOrName, amount }, tìm đúng sách thực tế trong DB, kiểm tra số lượng tồn kho,
   * và trả về trạng thái AWAITING_CONFIRMATION để AI hỏi lại khách trước khi chốt.
   */
  async executePrepareAddToCart(args: {
    items: { slugOrName: string; amount?: number }[];
  }): Promise<ToolExecutionOutcome> {
    const rawItems = Array.isArray(args.items) ? args.items : [];
    if (rawItems.length === 0) {
      return {
        toolName: 'prepareAddToCartTool',
        toolOutputText: CHAT_ASSISTANT_REPLIES.ASK_BOOK_FOR_CART,
        cartAction: null,
      };
    }

    try {
      const preparedItems: ChatCartItem[] = [];
      const suggestedProducts: ChatSuggestedProduct[] = [];
      const outOfStockNames: string[] = [];

      for (const reqItem of rawItems) {
        const keyword = (reqItem.slugOrName || '').trim();
        if (!keyword) continue;

        const requestedAmount = Math.max(1, Math.round(Number(reqItem.amount || 1)));

        // 1. Tìm sách theo slug hoặc tên gần đúng (chỉ select trường công khai, không lấy cột cost)
        let product = await this.productRepository.findOne({
          where: [
            { slug: keyword, status: 1, isVerified: true },
            { name: ILike(`%${keyword}%`), status: 1, isVerified: true },
          ],
          select: {
            id: true,
            name: true,
            slug: true,
            price: true,
            finalPrice: true,
            shortDescribe: true,
            stockQuantity: true,
            soldCount: true,
          },
          relations: {
            albums: { media: true },
            categories: true,
            authors: true,
          },
        });

        // 2. Nếu không khớp trực tiếp, dùng Hybrid Search tìm cuốn sát nhất
        if (!product) {
          const hybridMatches = await this.productsService.searchHybridB(
            keyword,
            1,
            {
              alpha: 0.7,
              threshold: 0.65,
              minScore: 0.3,
              distanceMetric: 'ADAPTIVE',
            },
          );
          if (hybridMatches && hybridMatches.length > 0 && hybridMatches[0]) {
            product = await this.productRepository.findOne({
              where: { id: hybridMatches[0].id },
              select: {
                id: true,
                name: true,
                slug: true,
                price: true,
                finalPrice: true,
                shortDescribe: true,
                stockQuantity: true,
                soldCount: true,
              },
              relations: {
                albums: { media: true },
                categories: true,
                authors: true,
              },
            });
          }
        }

        if (!product) continue;

        const stock = Number(product.stockQuantity || 0);
        if (stock <= 0) {
          outOfStockNames.push(product.name || keyword);
          continue;
        }

        // Giới hạn số lượng thêm vào giỏ không vượt quá tồn kho thực tế
        const finalAmount = Math.min(stock, requestedAmount);
        const unitPrice = Number(product.finalPrice || product.price || 0);
        const totalPrice = unitPrice * finalAmount;
        const thumbnailUrl = product.albums?.[0]?.media?.fileUrl || null;

        preparedItems.push({
          productId: product.id,
          amount: finalAmount,
          name: product.name || '',
          slug: product.slug || '',
          unitPrice,
          totalPrice,
          stockQuantity: stock,
          thumbnailUrl,
        });

        suggestedProducts.push({
          id: product.id,
          name: product.name || '',
          slug: product.slug || '',
          price: Number(product.price || 0),
          finalPrice: unitPrice,
          shortDescribe: product.shortDescribe || '',
          stockQuantity: stock,
          soldCount: Number(product.soldCount || 0),
          thumbnailUrl,
          categories: product.categories?.map((c) => c.name || '') || [],
          authors: product.authors?.map((a) => a.name || '') || [],
        });
      }

      if (preparedItems.length === 0) {
        const msg =
          outOfStockNames.length > 0
            ? `Rất tiếc, cuốn sách "${outOfStockNames.join(', ')}" hiện đang tạm hết hàng nên chưa thể thêm vào giỏ.`
            : 'Không tìm thấy cuốn sách bạn muốn thêm vào giỏ hàng trong kho của Bookstore.';
        return {
          toolName: 'prepareAddToCartTool',
          toolOutputText: msg,
          suggestedProducts: [],
          cartAction: null,
        };
      }

      const totalAmount = preparedItems.reduce(
        (sum, item) => sum + item.totalPrice,
        0,
      );

      const summaryLines = preparedItems.map(
        (item, idx) =>
          `${idx + 1}. "${item.name}" (ID: ${item.productId}) — Số lượng: ${item.amount} cuốn | Đơn giá: ${item.unitPrice.toLocaleString('vi-VN')}đ | Thành tiền: ${item.totalPrice.toLocaleString('vi-VN')}đ`,
      );

      return {
        toolName: 'prepareAddToCartTool',
        toolOutputText: `Đã chuẩn bị danh sách chờ thêm vào giỏ hàng:\n${summaryLines.join('\n')}\nTổng tạm tính: ${totalAmount.toLocaleString('vi-VN')}đ.\nHãy hỏi xác nhận lại khách hàng một lần nữa (ví dụ: "Bạn xác nhận chốt thêm vào giỏ hàng nhé?") trước khi thực hiện.`,
        suggestedProducts,
        cartAction: {
          status: 'AWAITING_CONFIRMATION',
          items: preparedItems,
          totalAmount,
        },
      };
    } catch (error: any) {
      this.logger.error(
        `Lỗi khi thực thi prepareAddToCartTool: ${error?.message || error}`,
      );
      return {
        toolName: 'prepareAddToCartTool',
        toolOutputText: 'Không thể chuẩn bị giỏ hàng ngay lúc này, vui lòng thử lại.',
        cartAction: null,
      };
    }
  }

  /**
   * TOOL 5: Cung cấp thông tin chính sách chính thức của Bookstore (Hoàn tiền & Đổi trả, Vận chuyển, Thanh toán, Bản quyền sách).
   * Giúp AI trả lời thống nhất theo quy định của cửa hàng mà không tự suy diễn sai chính sách.
   * Nếu khách hỏi chính sách chưa được hỗ trợ, trả về văn bản thông báo ngoài phạm vi khả năng rõ ràng.
   */
  async executeGetStorePolicy(args: {
    topic?: StorePolicyTopic | string;
  }): Promise<ToolExecutionOutcome> {
    const rawTopic = (args.topic || '').toLowerCase().trim();

    // 1. Nhận diện các câu hỏi về chính sách/tính năng nằm ngoài phạm vi hỗ trợ của Bookstore
    // (như mua trả góp, tích điểm hội viên, chiết khấu đại lý/sỉ, tuyển dụng CTV, hóa đơn VAT công ty, đổi sách cũ, tài trợ...)
    const isExplicitlyUnsupported =
      /(trả\s*góp|tích\s*điểm|thành\s*viên|hội\s*viên|\bvip\b|sinh\s*nhật|tuyển\s*dụng|cộng\s*tác\s*viên|\bctv\b|đại\s*lý|mua\s*sỉ|chiết\s*khấu\s*sỉ|hóa\s*đơn\s*(đỏ|vat|công\s*ty)|thu\s*mua\s*sách|thuê\s*sách|đổi\s*sách\s*cũ|bảo\s*hiểm|tài\s*trợ|bọc\s*sách)/i.test(
        rawTopic,
      );

    let selectedTopic: StorePolicyTopic = 'general';

    if (isExplicitlyUnsupported || rawTopic === 'unsupported') {
      selectedTopic = 'unsupported';
    } else if (/(refund|hoàn tiền|đổi trả|trả hàng|sách lỗi|rách|hư hỏng)/i.test(rawTopic)) {
      selectedTopic = 'refund';
    } else if (/(shipping|vận chuyển|giao hàng|phí ship|ship|bao lâu nhận)/i.test(rawTopic)) {
      selectedTopic = 'shipping';
    } else if (/(payment|thanh toán|cod|vnpay|chuyển khoản|tiền mặt)/i.test(rawTopic)) {
      selectedTopic = 'payment';
    } else if (/(warranty|bảo hành|bản quyền|sách thật|chính hãng|sách giả|sách lậu)/i.test(rawTopic)) {
      selectedTopic = 'warranty';
    } else if (
      !rawTopic ||
      /(general|tổng hợp|tất cả chính sách|toàn bộ chính sách|chính sách mua hàng|chính sách của shop)/i.test(
        rawTopic,
      )
    ) {
      selectedTopic = 'general';
    } else {
      // Khi khách hỏi một chính sách cụ thể nhưng không thuộc 4 chính sách chính thức đã ban hành
      // -> Đưa về unsupported để AI không tự ý phỏng đoán hoặc bịa đặt chính sách
      selectedTopic = 'unsupported';
    }

    let policyText: string;
    if (selectedTopic === 'unsupported') {
      policyText = BOOKSTORE_UNSUPPORTED_POLICY_REPLY;
    } else if (selectedTopic === 'general') {
      policyText = [
        BOOKSTORE_STORE_POLICIES.refund,
        '',
        BOOKSTORE_STORE_POLICIES.shipping,
        '',
        BOOKSTORE_STORE_POLICIES.payment,
        '',
        BOOKSTORE_STORE_POLICIES.warranty,
      ].join('\n');
    } else {
      policyText = BOOKSTORE_STORE_POLICIES[selectedTopic];
    }

    return {
      toolName: 'getStorePolicyTool',
      toolOutputText: policyText,
      suggestedProducts: [],
      referencedOrders: [],
      cartAction: null,
    };
  }

  /**
   * TOOL 6: Gợi ý các cuốn sách tương tự thuần ngữ nghĩa AI (Option A: Pure Semantic Similarity qua pgvector Cosine Distance <=>).
   * Khi khách hỏi: "Có cuốn nào giống cuốn Nhà Giả Kim không?", công cụ này tìm sách gốc rồi gọi RecommendationsService.getSimilarBooks().
   */
  async executeGetSimilarBooks(args: {
    slugOrName: string;
    limit?: number;
  }): Promise<ToolExecutionOutcome> {
    const keyword = (args.slugOrName || '').trim();
    if (!keyword) {
      return {
        toolName: 'getSimilarBooksTool',
        toolOutputText:
          'Chưa xác định được tên cuốn sách gốc mà khách hàng muốn tìm sách tương tự.',
        suggestedProducts: [],
      };
    }

    try {
      // Bước 1: Tìm cuốn sách gốc theo slug hoặc tên gần đúng
      let sourceProduct = await this.productRepository.findOne({
        where: [
          { slug: keyword, status: 1, isVerified: true },
          { name: ILike(`%${keyword}%`), status: 1, isVerified: true },
        ],
        select: { id: true, name: true, slug: true },
      });

      if (!sourceProduct && this.productsService) {
        const hybridMatches = await this.productsService.searchHybridB(
          keyword,
          1,
          {
            alpha: 0.7,
            threshold: 0.65,
            minScore: 0.3,
            distanceMetric: 'ADAPTIVE',
          },
        );
        if (hybridMatches && hybridMatches.length > 0 && hybridMatches[0]) {
          sourceProduct = {
            id: hybridMatches[0].id,
            name: hybridMatches[0].name,
            slug: hybridMatches[0].slug,
          } as Product;
        }
      }

      if (!sourceProduct || !this.recommendationsService) {
        return {
          toolName: 'getSimilarBooksTool',
          toolOutputText: `Không tìm thấy cuốn sách gốc "${keyword}" trong cửa hàng để gợi ý sách tương tự.`,
          suggestedProducts: [],
        };
      }

      const simResult = await this.recommendationsService.getSimilarBooks(
        sourceProduct.slug || sourceProduct.id,
        args.limit ?? 5,
        0.6,
      );

      const suggestedProducts: ChatSuggestedProduct[] = simResult.items.map(
        (item) => ({
          id: item.id,
          name: item.name,
          slug: item.slug,
          price: item.price,
          finalPrice: item.finalPrice,
          shortDescribe: item.shortDescribe,
          stockQuantity: item.stockQuantity,
          soldCount: item.soldCount,
          thumbnailUrl: item.thumbnailUrl,
          categories: item.categories,
          authors: item.authors,
        }),
      );

      if (suggestedProducts.length === 0) {
        return {
          toolName: 'getSimilarBooksTool',
          toolOutputText: `Hiện chưa tìm thấy cuốn sách nào có độ tương đồng ngữ nghĩa trên 60% với cuốn "${sourceProduct.name}".`,
          suggestedProducts: [],
        };
      }

      const lines = simResult.items.map(
        (item, idx) =>
          `${idx + 1}. "${item.name}" — Giá: ${item.finalPrice.toLocaleString('vi-VN')}đ | Độ tương đồng AI: ${
            item.similarityScore !== null
              ? `${Math.round(item.similarityScore * 100)}%`
              : 'Thịnh hành'
          } (${item.recommendationReason})`,
      );

      return {
        toolName: 'getSimilarBooksTool',
        toolOutputText: `Danh sách ${simResult.items.length} cuốn sách có nội dung tương đồng nhất với cuốn "${sourceProduct.name}":\n${lines.join('\n')}`,
        suggestedProducts,
      };
    } catch (error: any) {
      this.logger.error(
        `Lỗi khi thực thi getSimilarBooksTool: ${error?.message || error}`,
      );
      return {
        toolName: 'getSimilarBooksTool',
        toolOutputText:
          'Không thể phân tích sách tương tự ngay lúc này, vui lòng thử lại sau.',
        suggestedProducts: [],
      };
    }
  }

  /**
   * Trích xuất nội dung tóm tắt từ mảng SectionBlock[] (giới hạn 800 ký tự để tối ưu Token gửi cho LLM)
   */
  private extractSectionSummary(
    sections?: SectionBlock[],
    fallbackDescribe?: string,
  ): string {
    const parts: string[] = [];

    if (sections && Array.isArray(sections) && sections.length > 0) {
      sections.forEach((block) => {
        if (!block) return;
        if (block.type === 'heading' && block.heading?.text) {
          parts.push(`[${block.heading.text}]`);
        } else if (block.type === 'paragraph' && block.content) {
          parts.push(block.content);
        } else if (block.type === 'quote' && block.content) {
          parts.push(`"${block.content}"`);
        } else if (block.type === 'list' && Array.isArray(block.list?.items)) {
          parts.push(block.list.items.join('; '));
        }
      });
    } else if (fallbackDescribe) {
      parts.push(fallbackDescribe.replace(/<[^>]+>/g, ' '));
    }

    const combined = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (!combined) return 'Chưa có bài viết chi tiết.';
    return combined.length > 800 ? `${combined.slice(0, 800)}...` : combined;
  }

  /**
   * Quy đổi mã trạng thái đơn hàng sang tiếng Việt thân thiện cho khách hàng
   */
  private translateOrderStatus(status?: OrderStatus): string {
    switch (status) {
      case OrderStatus.PENDING:
        return 'Chờ xác nhận';
      case OrderStatus.CONFIRMED:
        return 'Đã xác nhận - Đang chuẩn bị sách';
      case OrderStatus.SHIPPING:
        return 'Đang giao hàng';
      case OrderStatus.COMPLETED:
        return 'Đã giao hàng thành công';
      case OrderStatus.CANCELLED:
        return 'Đã hủy';
      case OrderStatus.REFUNDED:
        return 'Đã hoàn tiền';
      default:
        return 'Đang xử lý';
    }
  }
}
