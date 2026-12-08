jest.mock('uuid', () => ({
  v7: () => '019a0000-0000-7000-8000-000000000099',
}));

jest.mock('@nestjs/cache-manager', () => ({
  CACHE_MANAGER: 'CACHE_MANAGER',
}));

import {
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { OrdersService } from './orders.service';
import { OrderLockService } from './order-lock.service';
import { OrderStatus } from '@app/common/enums/order-status.enum';
import { PaymentStatus } from '@app/common/enums/payment-status.enum';
import { PaymentMethod } from '@app/common/enums/payment-method.enum';

describe('OrdersService & OrderLockService - Atomic Stock, Deadlock Prevention, Redis Lock & Refund Flow', () => {
  let ordersService: OrdersService;
  let orderLockService: OrderLockService;
  let mockOrderRepo: any;
  let mockDataSource: any;
  let mockQueryRunner: any;
  let mockUpdateQb: any;
  let mockMailProducer: any;
  let mockNotificationsGateway: any;
  let mockPaymentService: any;
  let mockCacheManager: any;
  let updatedProductIdsOrder: string[];

  beforeEach(() => {
    updatedProductIdsOrder = [];

    mockUpdateQb = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn((_sql: string, params: { id: string }) => {
        updatedProductIdsOrder.push(params.id);
        return mockUpdateQb;
      }),
      andWhere: jest.fn().mockReturnThis(),
      setParameter: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    mockQueryRunner = {
      connect: jest.fn().mockResolvedValue(undefined),
      startTransaction: jest.fn().mockResolvedValue(undefined),
      commitTransaction: jest.fn().mockResolvedValue(undefined),
      rollbackTransaction: jest.fn().mockResolvedValue(undefined),
      release: jest.fn().mockResolvedValue(undefined),
      manager: {
        find: jest.fn(),
        create: jest.fn((_entity: any, data: any) => ({ ...data })),
        save: jest.fn(async (entity: any) => ({
          id: entity.id || 'order-uuid-1',
          ...entity,
        })),
        createQueryBuilder: jest.fn(() => mockUpdateQb),
      },
    };

    mockOrderRepo = {
      findOne: jest.fn(),
      save: jest.fn(async (entity: any) => entity),
    };

    mockDataSource = {
      createQueryRunner: jest.fn(() => mockQueryRunner),
      manager: {
        findOne: jest.fn().mockResolvedValue({
          id: 'user-1',
          email: 'reader@bookstore.com',
          isVerified: true,
        }),
      },
    };

    mockMailProducer = {
      queueOrderConfirmation: jest.fn(),
    };

    mockNotificationsGateway = {
      notifyAdminNewOrder: jest.fn(),
      notifyUserOrderSuccess: jest.fn(),
      notifyUserOrderStatus: jest.fn(),
    };

    mockPaymentService = {
      refundOrderPayment: jest.fn().mockResolvedValue({
        refundPayment: { id: 'pay-ref-1', status: PaymentStatus.REFUNDED },
        gatewayResult: { success: true, responseCode: '00' },
      }),
    };

    mockCacheManager = {
      del: jest.fn().mockResolvedValue(undefined),
    };

    // Chạy ở môi trường Jest -> OrderLockService dùng cơ chế khóa bộ nhớ cục bộ tương đương Redis SET NX PX
    orderLockService = new OrderLockService();

    ordersService = new OrdersService(
      mockOrderRepo,
      mockDataSource,
      mockMailProducer,
      mockNotificationsGateway,
      orderLockService,
      mockPaymentService,
      mockCacheManager,
    );
  });

  // =========================================================================
  // 1. TẠO ĐƠN HÀNG: CHỐNG DEADLOCK, GỘP ITEM TRÙNG & ATOMIC UPDATE
  // =========================================================================
  describe('1. Tạo đơn hàng (Deadlock-safe sorting, Atomic Stock & Redis Lock)', () => {
    it('phải gộp item trùng productId, sắp xếp tăng dần theo productId để chống Deadlock, trừ kho Atomic và gửi Mail/Socket', async () => {
      mockQueryRunner.manager.find.mockResolvedValue([
        {
          id: 'prod-b',
          name: 'Atomic Habits',
          slug: 'atomic-habits',
          price: 150000,
          finalPrice: 120000,
          stockQuantity: 10,
          status: 1,
          isVerified: true,
        },
        {
          id: 'prod-a',
          name: 'Clean Code',
          slug: 'clean-code',
          price: 250000,
          finalPrice: 200000,
          stockQuantity: 5,
          status: 1,
          isVerified: true,
        },
      ]);

      // Cố tình truyền ngược thứ tự [prod-b, prod-a, prod-b] để kiểm tra gộp & sort
      const result = await ordersService.create(
        {
          customerName: 'Nguyễn Văn A',
          customerPhone: '0909123456',
          shippingAddress: 'Quận 1, TP.HCM',
          paymentMethod: PaymentMethod.COD,
          items: [
            { productId: 'prod-b', quantity: 1 },
            { productId: 'prod-a', quantity: 2 },
            { productId: 'prod-b', quantity: 2 },
          ],
        } as any,
        'user-1',
      );

      // Bắt buộc lock & update prod-a TRƯỚC prod-b để tránh Deadlock giữa các Transaction đồng thời
      expect(updatedProductIdsOrder).toEqual(['prod-a', 'prod-b']);
      // Tổng tiền: prod-a (2 * 200k = 400k) + prod-b (3 * 120k = 360k) = 760k + 30k ship = 790k
      expect(result.totalAmount).toBe(760000);
      expect(result.finalAmount).toBe(790000);
      expect(mockQueryRunner.commitTransaction).toHaveBeenCalledTimes(1);
      expect(mockQueryRunner.rollbackTransaction).not.toHaveBeenCalled();
      expect(mockMailProducer.queueOrderConfirmation).toHaveBeenCalledTimes(1);
      expect(mockNotificationsGateway.notifyAdminNewOrder).toHaveBeenCalledTimes(1);
      expect(mockNotificationsGateway.notifyUserOrderSuccess).toHaveBeenCalledTimes(1);
      // Phải xóa cache chi tiết sản phẩm (/products/:slug & /products/id/:id) sau khi trừ kho
      expect(mockCacheManager.del).toHaveBeenCalledWith('/apis/v1/products/clean-code');
      expect(mockCacheManager.del).toHaveBeenCalledWith('/apis/v1/products/id/prod-a');
      expect(mockCacheManager.del).toHaveBeenCalledWith('/apis/v1/products/atomic-habits');
      expect(mockCacheManager.del).toHaveBeenCalledWith('/apis/v1/products/id/prod-b');
    });

    it('phải ROLLBACK toàn bộ Transaction VÀ hoàn lại tồn kho đã giữ trên Redis khi PostgreSQL affected === 0', async () => {
      const restoreSpy = jest.spyOn(orderLockService, 'restoreStockAtomic');
      mockQueryRunner.manager.find.mockResolvedValue([
        {
          id: 'prod-a',
          name: 'Clean Code',
          slug: 'clean-code',
          price: 200000,
          finalPrice: 200000,
          stockQuantity: 1,
          status: 1,
          isVerified: true,
        },
      ]);
      // Giả lập có người khác vừa mua mất cuốn cuối cùng ngay trước câu UPDATE
      mockUpdateQb.execute.mockResolvedValueOnce({ affected: 0 });

      await expect(
        ordersService.create(
          {
            customerName: 'User Race',
            customerPhone: '0909123456',
            shippingAddress: 'TP.HCM',
            paymentMethod: PaymentMethod.VNPAY,
            items: [{ productId: 'prod-a', quantity: 1 }],
          } as any,
          'user-1',
        ),
      ).rejects.toThrow(BadRequestException);

      expect(mockQueryRunner.rollbackTransaction).toHaveBeenCalledTimes(1);
      expect(restoreSpy).toHaveBeenCalledWith('prod-a', 1);
      expect(mockQueryRunner.commitTransaction).not.toHaveBeenCalled();
      expect(mockQueryRunner.release).toHaveBeenCalledTimes(1);
      expect(mockMailProducer.queueOrderConfirmation).not.toHaveBeenCalled();
    });

    it('phải chặn Double-Click / Concurrent Checkout từ cùng 1 User bằng Distributed Lock (409 Conflict) và tự nhả lock sau khi xong', async () => {
      let releaseFirstCheckout!: () => void;
      const firstCheckoutHold = new Promise<void>((resolve) => {
        releaseFirstCheckout = resolve;
      });

      mockQueryRunner.manager.find.mockImplementation(async () => {
        await firstCheckoutHold;
        return [
          {
            id: 'prod-a',
            name: 'Clean Code',
            price: 200000,
            finalPrice: 200000,
            stockQuantity: 5,
            status: 1,
            isVerified: true,
          },
        ];
      });

      const dto = {
        customerName: 'Double Click User',
        customerPhone: '0909123456',
        shippingAddress: 'TP.HCM',
        paymentMethod: PaymentMethod.COD,
        items: [{ productId: 'prod-a', quantity: 1 }],
      } as any;

      // Bắt đầu Request 1 (đang giữ lock)
      const firstPromise = ordersService.create(dto, 'user-1');

      // Đợi 1 tick để Request 1 kịp lấy lock
      await Promise.resolve();

      // Request 2 bắn song song từ cùng user-1 -> Phải bị chặn ngay với 409 Conflict
      await expect(ordersService.create(dto, 'user-1')).rejects.toThrow(
        ConflictException,
      );

      // Cho Request 1 hoàn tất -> Lock phải được tự động nhả
      releaseFirstCheckout();
      const firstOrder = await firstPromise;
      expect(firstOrder.finalAmount).toBe(230000);

      // Request 3 chạy sau khi Request 1 xong -> Phải thành công bình thường
      const thirdOrder = await ordersService.create(dto, 'user-1');
      expect(thirdOrder.finalAmount).toBe(230000);
    });

    it('phải từ chối đặt hàng nếu tài khoản chưa xác thực Email', async () => {
      mockDataSource.manager.findOne.mockResolvedValueOnce({
        id: 'user-unverified',
        email: 'unverified@bookstore.com',
        isVerified: false,
      });

      await expect(
        ordersService.create(
          {
            customerName: 'Chưa Verify',
            customerPhone: '0909123456',
            shippingAddress: 'TP.HCM',
            paymentMethod: PaymentMethod.COD,
            items: [{ productId: 'prod-a', quantity: 1 }],
          } as any,
          'user-unverified',
        ),
      ).rejects.toThrow(BadRequestException);

      expect(mockDataSource.createQueryRunner).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 2. HỦY ĐƠN, HOÀN KHO & HOÀN TIỀN VNPAY (REFUND FLOW)
  // =========================================================================
  describe('2. Hủy đơn hàng, Hoàn kho an toàn & Luồng Hoàn tiền VNPAY (Refund)', () => {
    it('khách hủy đơn COD ở trạng thái PENDING -> chuyển CANCELLED, hoàn kho và KHÔNG gọi hoàn tiền VNPAY', async () => {
      const pendingOrder = {
        id: 'order-cod-1',
        code: 'ORD-111111',
        status: OrderStatus.PENDING,
        paymentStatus: PaymentStatus.UNPAID,
        paymentMethod: PaymentMethod.COD,
        finalAmount: 230000,
        user: { id: 'user-1' },
        items: [{ product: { id: 'prod-a' }, quantity: 2 }],
      };
      mockOrderRepo.findOne.mockResolvedValue(pendingOrder);

      const cancelled = await ordersService.cancelMyOrder(
        'order-cod-1',
        'user-1',
      );

      expect(cancelled.status).toBe(OrderStatus.CANCELLED);
      expect(cancelled.paymentStatus).toBe(PaymentStatus.UNPAID);
      expect(mockPaymentService.refundOrderPayment).not.toHaveBeenCalled();
      expect(mockQueryRunner.commitTransaction).toHaveBeenCalledTimes(1);
      expect(updatedProductIdsOrder).toEqual(['prod-a']);
      expect(mockNotificationsGateway.notifyUserOrderStatus).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({ status: OrderStatus.CANCELLED }),
        OrderStatus.PENDING,
      );
    });

    it('khách hủy đơn VNPAY đã thanh toán (CONFIRMED + PAID) trước khi giao hàng -> gọi VNPAY Refund, hoàn kho và chuyển REFUNDED', async () => {
      const paidOrder = {
        id: 'order-vnpay-1',
        code: 'ORD-222222',
        status: OrderStatus.CONFIRMED,
        paymentStatus: PaymentStatus.PAID,
        paymentMethod: PaymentMethod.VNPAY,
        finalAmount: 450000,
        user: { id: 'user-1' },
        items: [
          { product: { id: 'prod-z' }, quantity: 1 },
          { product: { id: 'prod-a' }, quantity: 2 },
        ],
      };
      mockOrderRepo.findOne.mockResolvedValue(paidOrder);

      const refunded = await ordersService.cancelMyOrder(
        'order-vnpay-1',
        'user-1',
        '192.168.1.10',
      );

      expect(mockPaymentService.refundOrderPayment).toHaveBeenCalledTimes(1);
      expect(mockPaymentService.refundOrderPayment).toHaveBeenCalledWith(
        paidOrder,
        'user-1',
        '192.168.1.10',
        expect.stringContaining('ORD-222222'),
      );
      // Hoàn kho cũng phải sắp xếp tăng dần để chống Deadlock
      expect(updatedProductIdsOrder).toEqual(['prod-a', 'prod-z']);
      expect(refunded.status).toBe(OrderStatus.REFUNDED);
      expect(refunded.paymentStatus).toBe(PaymentStatus.REFUNDED);
      expect(mockQueryRunner.commitTransaction).toHaveBeenCalledTimes(1);
    });

    it('phải chặn khách tự hủy nếu đơn đã đang giao hàng (SHIPPING) hoặc đã hoàn tiền (REFUNDED)', async () => {
      mockOrderRepo.findOne.mockResolvedValueOnce({
        id: 'order-ship-1',
        status: OrderStatus.SHIPPING,
        paymentStatus: PaymentStatus.PAID,
        user: { id: 'user-1' },
        items: [],
      });

      await expect(
        ordersService.cancelMyOrder('order-ship-1', 'user-1'),
      ).rejects.toThrow(BadRequestException);

      mockOrderRepo.findOne.mockResolvedValueOnce({
        id: 'order-ref-1',
        status: OrderStatus.REFUNDED,
        paymentStatus: PaymentStatus.REFUNDED,
        user: { id: 'user-1' },
        items: [],
      });

      await expect(
        ordersService.cancelMyOrder('order-ref-1', 'user-1'),
      ).rejects.toThrow(BadRequestException);

      expect(mockPaymentService.refundOrderPayment).not.toHaveBeenCalled();
    });

    it('phải chặn mở lại đơn đã REFUNDED/CANCELLED và chặn hoàn tác thanh toán PAID -> UNPAID', async () => {
      mockOrderRepo.findOne.mockResolvedValueOnce({
        id: 'order-ref-2',
        status: OrderStatus.REFUNDED,
        paymentStatus: PaymentStatus.REFUNDED,
        items: [],
      });

      await expect(
        ordersService.updateStatus(
          'order-ref-2',
          { status: OrderStatus.CONFIRMED },
          'admin-1',
        ),
      ).rejects.toThrow(BadRequestException);

      mockOrderRepo.findOne.mockResolvedValueOnce({
        id: 'order-paid-2',
        status: OrderStatus.CONFIRMED,
        paymentStatus: PaymentStatus.PAID,
        items: [],
      });

      await expect(
        ordersService.updateStatus(
          'order-paid-2',
          { paymentStatus: PaymentStatus.UNPAID },
          'admin-1',
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
