import {
  Injectable,
  BadRequestException,
  NotFoundException,
  Optional,
  Inject,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, In } from 'typeorm';
import { Order } from './entities/order.entity';
import { OrderItem } from './entities/order-item.entity';
import { Product } from '../products/entities/product.entity';
import { CreateOrderDto } from './dto/create-order.dto';
import { UpdateOrderStatusDto } from './dto/update-order-status.dto';
import { OrderStatus } from '@app/common/enums/order-status.enum';
import { User } from '../users/entities/user.entity';
import { MailProducer } from '../mail/mail.producer';
import { MailOrderConfirmationPayload } from '../mail/interfaces/mail-payload.interface';
import { NotificationsGateway } from '../notifications/notifications.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '@app/common/enums/notification-type.enum';
import { PaymentStatus } from '@app/common/enums/payment-status.enum';
import { PaymentMethod } from '@app/common/enums/payment-method.enum';
import { OrderLockService } from './order-lock.service';
import { PaymentService } from '../payment/payment.service';

@Injectable()
export class OrdersService {
  constructor(
    @InjectRepository(Order) private orderRepo: Repository<Order>,
    // Inject thêm DataSource để quản lý Transaction bằng tay
    private dataSource: DataSource,
    private readonly mailProducer: MailProducer,
    private readonly notificationsGateway: NotificationsGateway,
    @Optional() private readonly orderLockService?: OrderLockService,
    @Optional() private readonly paymentService?: PaymentService,
    @Optional() @Inject(CACHE_MANAGER) private readonly cacheManager?: Cache,
    @Optional()
    private readonly notificationsService?: NotificationsService,
  ) {}

  // ==========================================
  // 1. TẠO ĐƠN HÀNG (REDIS LOCK + DEADLOCK-SAFE SORT + ATOMIC UPDATE)
  // ==========================================
  async create(
    createOrderDto: CreateOrderDto,
    currentUserId: string,
  ): Promise<Order> {
    const runCheckout = async (): Promise<Order> => {
      // 1. Kiểm tra User đã xác thực email
      const user = await this.validateUserForOrder(currentUserId);

      // 2. Gộp item trùng productId và sắp xếp theo productId tăng dần để CHỐNG DEADLOCK PostgreSQL
      const normalizedItems = this.normalizeAndSortOrderItems(
        createOrderDto.items || [],
      );
      if (normalizedItems.length === 0) {
        throw new BadRequestException('Giỏ hàng không được để trống');
      }

      const queryRunner = this.dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();

      const reservedInRedis: Array<{ productId: string; quantity: number }> = [];
      const touchedProducts: Array<{ id: string; slug?: string }> = [];

      try {
        let totalAmount = 0;
        const orderItems: OrderItem[] = [];
        const productIds = normalizedItems.map((item) => item.productId);

        const products = await queryRunner.manager.find(Product, {
          where: { id: In(productIds) },
          select: {
            id: true,
            name: true,
            slug: true,
            price: true,
            stockQuantity: true,
            finalPrice: true,
            status: true,
            isVerified: true,
          },
        });

        const productMap = new Map(products.map((p) => [p.id, p]));

        for (const item of normalizedItems) {
          const product = productMap.get(item.productId);

          if (!product) {
            throw new NotFoundException(
              `Sản phẩm ${item.productId} không tồn tại.`,
            );
          }

          // Kiểm tra trạng thái & tồn kho sản phẩm
          this.validateProductForOrder(product, item.productId, item.quantity);

          // Tầng 1: Giữ & trừ kho nguyên tử bằng Redis Lua Script (chặn vượt tồn kho tức thời)
          if (this.orderLockService) {
            const redisReserve = await this.orderLockService.reserveStockAtomic(
              product.id,
              item.quantity,
              Number(product.stockQuantity || 0),
            );
            if (!redisReserve.ok) {
              throw new BadRequestException(
                `Sản phẩm "${product.name}" vừa có người mua hết trên hệ thống, không đủ số lượng.`,
              );
            }
            reservedInRedis.push({
              productId: product.id,
              quantity: item.quantity,
            });
          }

          // Tầng 2: Trừ kho Atomic trên PostgreSQL (Row-level lock đảm bảo ACID tuyệt đối)
          const updateResult = await queryRunner.manager
            .createQueryBuilder()
            .update(Product)
            .set({
              stockQuantity: () => `"stock_quantity" - :qty`,
              soldCount: () => `"sold_count" + :qty`,
            })
            .where('id = :id', { id: product.id })
            .andWhere('"stock_quantity" >= :qty', { qty: item.quantity })
            .setParameter('qty', item.quantity)
            .execute();

          if (updateResult.affected === 0) {
            throw new BadRequestException(
              `Sản phẩm "${product.name}" có người vừa mua mất, không đủ số lượng.`,
            );
          }

          touchedProducts.push({ id: product.id, slug: product.slug });

          const unitPrice = Number(product.finalPrice || product.price || 0);
          const totalPrice = unitPrice * item.quantity;
          totalAmount += totalPrice;

          orderItems.push(
            queryRunner.manager.create(OrderItem, {
              product: { id: product.id },
              productName: product.name,
              quantity: item.quantity,
              unitPrice,
              totalPrice,
              createBy: currentUserId,
            }),
          );
        }

        const shippingFee = 30000;
        const finalAmount = totalAmount + shippingFee;
        const orderCode = `ORD-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 1000)}`;

        const newOrder = queryRunner.manager.create(Order, {
          code: orderCode,
          user: { id: currentUserId },
          customerName: createOrderDto.customerName,
          customerPhone: createOrderDto.customerPhone,
          shippingAddress: createOrderDto.shippingAddress,
          note: createOrderDto.note || '',
          noteAdmin: createOrderDto.noteAdmin || '',
          paymentMethod: createOrderDto.paymentMethod,
          totalAmount,
          shippingFee,
          finalAmount,
          items: orderItems,
          createBy: currentUserId,
        });

        const savedOrder = await queryRunner.manager.save(newOrder);
        await queryRunner.commitTransaction();

        // Xóa cache chi tiết sản phẩm (/products/:slug & /products/id/:id) để FE thấy tồn kho mới ngay lập tức
        await this.invalidateProductsCache(touchedProducts);

        this.sendMailOrder(createOrderDto, savedOrder, user, orderItems);
        if (this.notificationsService) {
          void this.notificationsService.notifyAdmin({
            type: NotificationType.ORDER_CREATED,
            title: 'Có đơn hàng mới',
            message: `Đơn hàng ${savedOrder.code} vừa được tạo với tổng giá trị ${Number(savedOrder.finalAmount || 0).toLocaleString('vi-VN')}đ.`,
            metadata: {
              orderId: savedOrder.id,
              orderCode: savedOrder.code,
              totalAmount: savedOrder.finalAmount,
            },
            actorId: currentUserId,
            legacyEvent: {
              event: 'new_order',
              payload: {
                message: 'Có đơn hàng mới!',
                orderCode: savedOrder.code,
              },
            },
          });
          void this.notificationsService.notifyUser({
            recipientId: currentUserId,
            type: NotificationType.ORDER_CREATED,
            title: 'Đặt hàng thành công',
            message: `Đặt hàng thành công! Mã đơn của bạn là ${savedOrder.code}. Chúng tôi đang chuẩn bị hàng.`,
            metadata: {
              orderId: savedOrder.id,
              orderCode: savedOrder.code,
              totalAmount: savedOrder.finalAmount,
            },
            actorId: currentUserId,
            legacyEvent: {
              event: 'order_created_success',
              payload: {
                message: `Đặt hàng thành công! Mã đơn của bạn là ${savedOrder.code}. Chúng tôi đang chuẩn bị hàng.`,
                orderCode: savedOrder.code,
                totalAmount: savedOrder.finalAmount,
              },
            },
          });
        } else {
          this.notificationsGateway.notifyAdminNewOrder(savedOrder);
          this.notificationsGateway.notifyUserOrderSuccess(
            currentUserId,
            savedOrder,
          );
        }

        return savedOrder;
      } catch (error) {
        await queryRunner.rollbackTransaction();
        // Bù trừ hoàn lại số lượng đã giữ trên Redis nếu PostgreSQL Transaction thất bại
        if (this.orderLockService && reservedInRedis.length > 0) {
          await Promise.all(
            reservedInRedis.map((r) =>
              this.orderLockService!.restoreStockAtomic(
                r.productId,
                r.quantity,
              ),
            ),
          );
        }
        throw error;
      } finally {
        await queryRunner.release();
      }
    };

    // Bọc bằng Redis Distributed Lock để chặn Double-Click / Concurrent Checkout từ cùng 1 User
    if (this.orderLockService) {
      return this.orderLockService.withLock(
        `order:checkout:user:${currentUserId}`,
        5000,
        'Đơn hàng trước đó của bạn đang được xử lý, vui lòng đợi trong giây lát.',
        runCheckout,
      );
    }

    return runCheckout();
  }

  // ==========================================
  // 2. CẬP NHẬT TRẠNG THÁI (HOÀN KHO + HOÀN TIỀN VNPAY KHI HỦY ĐƠN ĐÃ THANH TOÁN)
  // ==========================================
  async updateStatus(
    id: string,
    updateDto: UpdateOrderStatusDto,
    currentUserId: string,
    ipAddr: string = '127.0.0.1',
  ) {
    const executeUpdate = async () => {
      const order = await this.orderRepo.findOne({
        where: { id },
        relations: { items: { product: true }, user: true },
      });

      if (!order) throw new NotFoundException('Đơn hàng không tồn tại');

      // Kiểm tra nếu body rỗng
      if (
        updateDto.status === undefined &&
        updateDto.paymentStatus === undefined &&
        updateDto.noteAdmin === undefined
      ) {
        throw new BadRequestException(
          'Vui lòng cung cấp ít nhất một thông tin cần cập nhật (status, paymentStatus hoặc noteAdmin).',
        );
      }

      this.validateOrderTransition(order, updateDto);

      const oldStatus = order.status as OrderStatus;
      let newStatus = updateDto.status || oldStatus;

      if (updateDto.paymentStatus) order.paymentStatus = updateDto.paymentStatus;
      if (updateDto.noteAdmin !== undefined) order.noteAdmin = updateDto.noteAdmin;
      if (currentUserId) order.updateBy = currentUserId;

      if (
        oldStatus === newStatus &&
        !updateDto.paymentStatus &&
        updateDto.noteAdmin === undefined
      ) {
        return order; // Không có gì thay đổi
      }

      const isCancellingOrRefunding =
        (newStatus === OrderStatus.CANCELLED ||
          newStatus === OrderStatus.REFUNDED) &&
        oldStatus !== OrderStatus.CANCELLED &&
        oldStatus !== OrderStatus.REFUNDED;

      // LOGIC HOÀN KHO & HOÀN TIỀN (REFUND): Nếu đơn chuyển sang CANCELLED hoặc REFUNDED
      if (isCancellingOrRefunding) {
        const shouldRefundPaidOrder =
          order.paymentStatus === PaymentStatus.PAID;

        // 1. Nếu đơn đã thanh toán online (VNPAY), gọi hoàn tiền qua cổng thanh toán TRƯỚC khi chốt DB
        if (
          shouldRefundPaidOrder &&
          order.paymentMethod === PaymentMethod.VNPAY &&
          this.paymentService
        ) {
          await this.paymentService.refundOrderPayment(
            order,
            currentUserId || order.user?.id || 'SYSTEM',
            ipAddr,
            updateDto.noteAdmin || `Hoàn tiền khi hủy đơn hàng ${order.code}`,
          );
        }

        const queryRunner = this.dataSource.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();

        try {
          const items = [...(order.items || [])].sort((a, b) =>
            String(a.product?.id || '').localeCompare(
              String(b.product?.id || ''),
            ),
          );
          if (items.length === 0) {
            throw new BadRequestException('Giỏ hàng không tồn tại');
          }

          for (const item of items) {
            if (item.product) {
              const safeQty = Math.max(1, Math.floor(Number(item.quantity || 1)));
              await queryRunner.manager
                .createQueryBuilder()
                .update(Product)
                .set({
                  stockQuantity: () => `"stock_quantity" + :qty`,
                  soldCount: () => `GREATEST(0, "sold_count" - :qty)`,
                })
                .where('id = :id', { id: item.product.id })
                .setParameter('qty', safeQty)
                .execute();
            }
          }

          if (shouldRefundPaidOrder) {
            order.paymentStatus = PaymentStatus.REFUNDED;
            newStatus = OrderStatus.REFUNDED;
          }
          order.status = newStatus;

          const savedOrder = await queryRunner.manager.save(order);
          await queryRunner.commitTransaction();

          // Đồng bộ hoàn kho lên Redis Lua và xóa cache chi tiết sản phẩm để FE hiển thị tồn kho mới
          const restoredProducts: Array<{ id: string; slug?: string }> = [];
          for (const item of items) {
            if (item.product) {
              const safeQty = Math.max(1, Math.floor(Number(item.quantity || 1)));
              if (this.orderLockService) {
                await this.orderLockService.restoreStockAtomic(
                  item.product.id,
                  safeQty,
                );
              }
              restoredProducts.push({
                id: item.product.id,
                slug: item.product.slug,
              });
            }
          }
          await this.invalidateProductsCache(restoredProducts);

          if (order.user || currentUserId) {
            const userIdToNotify = order.user?.id || currentUserId;
            if (this.notificationsService && userIdToNotify) {
              const notifType =
                newStatus === OrderStatus.REFUNDED
                  ? NotificationType.PAYMENT_REFUNDED
                  : NotificationType.ORDER_CANCELLED;
              const notifTitle =
                newStatus === OrderStatus.REFUNDED
                  ? 'Đơn hàng đã được hoàn tiền'
                  : 'Đơn hàng đã bị hủy';
              void this.notificationsService.notifyUser({
                recipientId: userIdToNotify,
                type: notifType,
                title: notifTitle,
                message: `Đơn hàng ${savedOrder.code} đã chuyển trạng thái từ [${oldStatus}] sang [${savedOrder.status}].`,
                metadata: {
                  orderId: savedOrder.id,
                  orderCode: savedOrder.code,
                  oldStatus,
                  newStatus: savedOrder.status,
                },
                actorId: currentUserId,
                legacyEvent: {
                  event: 'order_status_updated',
                  payload: {
                    message: `Đơn hàng ${savedOrder.code} đã chuyển trạng thái từ [${oldStatus}] sang [${savedOrder.status}].`,
                    orderCode: savedOrder.code,
                    oldStatus,
                    newStatus: savedOrder.status,
                  },
                },
              });
              void this.notificationsService.notifyAdmin({
                type: notifType,
                title: `${notifTitle}: ${savedOrder.code}`,
                message: `Đơn hàng ${savedOrder.code} đã chuyển từ [${oldStatus}] sang [${savedOrder.status}].`,
                metadata: {
                  orderId: savedOrder.id,
                  orderCode: savedOrder.code,
                  oldStatus,
                  newStatus: savedOrder.status,
                },
                actorId: currentUserId,
              });
            } else {
              this.notificationsGateway.notifyUserOrderStatus(
                userIdToNotify,
                savedOrder,
                oldStatus,
              );
            }
          }
          return savedOrder;
        } catch (error) {
          await queryRunner.rollbackTransaction();
          if (error instanceof BadRequestException) throw error;
          throw new BadRequestException('Lỗi khi hoàn kho, không thể hủy đơn.');
        } finally {
          await queryRunner.release();
        }
      }

      order.status = newStatus;
      const savedOrder = await this.orderRepo.save(order);

      if (oldStatus !== newStatus) {
        const userIdToNotify = order.user?.id || currentUserId;
        if (this.notificationsService && userIdToNotify) {
          void this.notificationsService.notifyUser({
            recipientId: userIdToNotify,
            type: NotificationType.ORDER_STATUS_UPDATED,
            title: 'Cập nhật trạng thái đơn hàng',
            message: `Đơn hàng ${savedOrder.code} đã chuyển trạng thái từ [${oldStatus}] sang [${savedOrder.status}].`,
            metadata: {
              orderId: savedOrder.id,
              orderCode: savedOrder.code,
              oldStatus,
              newStatus: savedOrder.status,
            },
            actorId: currentUserId,
            legacyEvent: {
              event: 'order_status_updated',
              payload: {
                message: `Đơn hàng ${savedOrder.code} đã chuyển trạng thái từ [${oldStatus}] sang [${savedOrder.status}].`,
                orderCode: savedOrder.code,
                oldStatus,
                newStatus: savedOrder.status,
              },
            },
          });
        } else {
          this.notificationsGateway.notifyUserOrderStatus(
            userIdToNotify,
            savedOrder,
            oldStatus,
          );
        }
      }

      return savedOrder;
    };

    // Bọc Redis Lock theo orderId khi hủy/hoàn tiền để chống Double-Refund song song
    const isSensitiveTransition =
      updateDto.status === OrderStatus.CANCELLED ||
      updateDto.status === OrderStatus.REFUNDED;
    if (isSensitiveTransition && this.orderLockService) {
      return this.orderLockService.withLock(
        `order:cancel:${id}`,
        8000,
        'Yêu cầu hủy / hoàn tiền đơn hàng này đang được xử lý, vui lòng đợi.',
        executeUpdate,
      );
    }

    return executeUpdate();
  }

  async sendMailOrder(
    createOrderDto: CreateOrderDto,
    savedOrder: Order,
    currentUser: User,
    orderItems: OrderItem[],
  ) {
    const mailPayload = {
      to: currentUser.email, // Nhớ đảm bảo User entity có trường email nhé
      username: createOrderDto.customerName,
      order_id: savedOrder.code,
      // Format ngày giờ Việt Nam
      order_date: new Date().toLocaleString('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
      }),
      total_amount: savedOrder.finalAmount
        ? savedOrder.finalAmount.toLocaleString('vi-VN') + ' VNĐ'
        : '0 VNĐ',
      shipping_address: savedOrder.shippingAddress,
      items: orderItems.map((item) => ({
        name: item.productName,
        quantity: item.quantity,
        price: item.unitPrice
          ? item.unitPrice.toLocaleString('vi-VN') + ' VNĐ'
          : '0 VNĐ',
      })),
    };

    // Ném thẳng vào Redis Queue (Chạy ngầm cực nhanh, API return ngay lập tức không bị đơ)
    this.mailProducer.queueOrderConfirmation(
      mailPayload as MailOrderConfirmationPayload,
    );
  }

  // ==========================================
  // 3. LẤY DANH SÁCH ĐƠN HÀNG (Dành cho Admin)
  // ==========================================
  async findAll(
    page: number = 1,
    limit: number = 10,
    whereCondition?: any,
    orderCondition?: any,
  ) {
    page = Math.max(1, page || 1);
    limit = Math.min(1000, Math.max(1, limit || 10));
    const skip = (page - 1) * limit;
    const safeOrder = {
      ...(orderCondition && Object.keys(orderCondition).length > 0
        ? orderCondition
        : { createdAt: 'DESC' }),
      ...(!orderCondition?.id ? { id: 'ASC' } : {}),
    };

    const [orders, total] = await this.orderRepo.findAndCount({
      where: whereCondition,
      relations: {
        user: true,
      },
      order: safeOrder,
      skip,
      take: limit,
    });

    return {
      data: orders,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  // ==========================================
  // 4. LẤY LỊCH SỬ ĐƠN HÀNG CỦA 1 USER (Dành cho Khách hàng)
  // ==========================================
  async findAllByUser(
    page: number = 1,
    limit: number = 10,
    whereCondition?: any,
    orderCondition?: any,
  ) {
    page = Math.max(1, page || 1);
    limit = Math.min(1000, Math.max(1, limit || 10));
    const skip = (page - 1) * limit;
    const safeOrder = {
      ...(orderCondition && Object.keys(orderCondition).length > 0
        ? orderCondition
        : { createdAt: 'DESC' }),
      ...(!orderCondition?.id ? { id: 'ASC' } : {}),
    };

    const [orders, total] = await this.orderRepo.findAndCount({
      where: whereCondition,
      relations: {
        items: {
          product: {
            albums: { media: true },
          },
        },
      },
      order: safeOrder,
      skip,
      take: limit,
    });

    return {
      data: orders,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  // ==========================================
  // 5. XEM CHI TIẾT 1 ĐƠN HÀNG
  // ==========================================
  async findOne(id: string, currentUserId?: string) {
    const whereCondition: any = currentUserId
      ? { id, user: { id: currentUserId } }
      : { id };

    const order = await this.orderRepo.findOne({
      where: whereCondition,
      // Kéo user (để xem ai đặt) và items.product (để load hình ảnh/slug sản phẩm)
      relations: {
        user: true,
        items: {
          product: {
            albums: { media: true },
          },
        },
        payments: true,
      },
    });

    if (!order) {
      throw new NotFoundException(
        currentUserId
          ? 'Không tìm thấy đơn hàng của bạn'
          : 'Không tìm thấy đơn hàng',
      );
    }
    return order;
  }

  async cancelMyOrder(
    orderId: string,
    currentUserId: string,
    ipAddr: string = '127.0.0.1',
  ) {
    const order = await this.orderRepo.findOne({
      where: { id: orderId, user: { id: currentUserId } }, // Đảm bảo đơn này của đúng User đó
      relations: { items: { product: true } },
    });

    if (!order) {
      throw new NotFoundException('Không tìm thấy đơn hàng của bạn');
    }

    const canCancelPending = order.status === OrderStatus.PENDING;
    const canCancelAndRefundConfirmedPaid =
      order.status === OrderStatus.CONFIRMED &&
      order.paymentStatus === PaymentStatus.PAID;

    if (!canCancelPending && !canCancelAndRefundConfirmedPaid) {
      throw new BadRequestException(
        'Bạn chỉ có thể hủy đơn hàng đang chờ xác nhận hoặc đơn đã thanh toán nhưng chưa giao cho đơn vị vận chuyển.',
      );
    }

    // Tận dụng lại hàm updateStatus (đã tích hợp Redis Lock + Hoàn kho + Hoàn tiền VNPAY nếu đã PAID)
    const updateDto = new UpdateOrderStatusDto();
    updateDto.status = canCancelAndRefundConfirmedPaid
      ? OrderStatus.REFUNDED
      : OrderStatus.CANCELLED;

    return this.updateStatus(order.id, updateDto, currentUserId, ipAddr);
  }

  // ==========================================
  // HÀM BỔ TRỢ (PRIVATE METHODS) - CLEAN CODE
  // ==========================================

  /**
   * Gộp các sản phẩm trùng productId trong cùng 1 giỏ hàng và sắp xếp tăng dần theo productId
   * để mọi Transaction luôn khóa dòng (row-level lock) theo cùng 1 thứ tự nhất quán -> Chống Deadlock PostgreSQL.
   */
  private normalizeAndSortOrderItems(
    rawItems: Array<{ productId?: string; quantity?: number }>,
  ): Array<{ productId: string; quantity: number }> {
    const merged = new Map<string, number>();

    for (const item of rawItems) {
      const productId = String(item.productId || '').trim();
      if (!productId) continue;
      const qty = Math.floor(Number(item.quantity ?? 1));
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new BadRequestException(
          `Số lượng đặt mua cho sản phẩm ${productId} phải là số nguyên dương.`,
        );
      }
      merged.set(productId, (merged.get(productId) || 0) + qty);
    }

    return Array.from(merged.entries())
      .map(([productId, quantity]) => ({ productId, quantity }))
      .sort((a, b) => a.productId.localeCompare(b.productId));
  }

  /**
   * Xóa cache API chi tiết sản phẩm (/apis/v1/products/:slug và /apis/v1/products/id/:id)
   * sau khi tồn kho (stockQuantity) & lượt bán (soldCount) thay đổi do đặt hàng hoặc hủy/hoàn tiền.
   */
  private async invalidateProductsCache(
    products: Array<{ id: string; slug?: string }>,
  ): Promise<void> {
    if (!this.cacheManager || !products || products.length === 0) return;

    try {
      const keys: string[] = [];
      for (const p of products) {
        if (p.id) keys.push(`/apis/v1/products/id/${p.id}`);
        if (p.slug) keys.push(`/apis/v1/products/${p.slug}`);
      }
      await Promise.all(keys.map((k) => this.cacheManager!.del(k)));
    } catch {
      // Không làm gián đoạn luồng đơn hàng nếu xóa cache gặp sự cố tạm thời
    }
  }

  private async validateUserForOrder(userId: string): Promise<User> {
    const user = await this.dataSource.manager.findOne(User, {
      where: { id: userId },
    });

    if (!user) throw new NotFoundException('Người dùng không tồn tại');
    if (!user.isVerified) {
      throw new BadRequestException(
        'Vui lòng xác thực tài khoản (Verify Email) trước khi đặt hàng.',
      );
    }
    return user;
  }

  private validateProductForOrder(
    product: Product | undefined,
    productId: string,
    requestedQuantity: number,
  ) {
    if (!product) {
      throw new NotFoundException(`Sản phẩm ${productId} không tồn tại.`);
    }

    if (product.isVerified === false) {
      throw new BadRequestException(
        `Sản phẩm "${product.name}" hiện chưa bán.`,
      );
    }

    if (product.status !== 1) {
      throw new BadRequestException(
        `Sản phẩm "${product.name}" hiện tạm ngừng kinh doanh.`,
      );
    }
    if (product.stockQuantity === 0) {
      throw new BadRequestException(
        `Sản phẩm "${product.name}" hiện tại đã hết hàng.`,
      );
    }
    if (!product.stockQuantity) {
      throw new BadRequestException(
        `Sản phẩm "${product.name}" hiện tại đang nhập hàng.`,
      );
    }
    if (product.stockQuantity < requestedQuantity) {
      throw new BadRequestException(
        `Sản phẩm "${product.name}" không đủ số lượng (Chỉ còn ${product.stockQuantity}).`,
      );
    }
  }

  private validateOrderTransition(
    order: Order,
    updateDto: UpdateOrderStatusDto,
  ) {
    const oldStatus = order.status;
    const newStatus = updateDto.status || oldStatus;

    // Chặn đổi khi đã Hủy hoặc đã Hoàn tiền (chống double-refund / mở lại đơn đã đóng)
    if (
      (oldStatus === OrderStatus.CANCELLED ||
        oldStatus === OrderStatus.REFUNDED) &&
      newStatus !== oldStatus
    ) {
      throw new BadRequestException(
        'Không thể thay đổi trạng thái của đơn hàng đã bị hủy hoặc đã hoàn tiền.',
      );
    }

    // Chặn hoàn tác thanh toán (PAID -> UNPAID hoặc REFUNDED -> UNPAID/PAID)
    if (
      order.paymentStatus === PaymentStatus.PAID &&
      updateDto.paymentStatus === PaymentStatus.UNPAID
    ) {
      throw new BadRequestException(
        'Không thể chuyển đơn hàng đã thanh toán về trạng thái chưa thanh toán.',
      );
    }

    if (
      order.paymentStatus === PaymentStatus.REFUNDED &&
      updateDto.paymentStatus &&
      updateDto.paymentStatus !== PaymentStatus.REFUNDED
    ) {
      throw new BadRequestException(
        'Không thể thay đổi trạng thái thanh toán của đơn hàng đã hoàn tiền.',
      );
    }
  }
}
