jest.mock('uuid', () => ({
  v7: () => '019a0000-0000-7000-8000-000000000099',
}));

import { BadRequestException } from '@nestjs/common';
import * as qs from 'qs';
import { PaymentService } from './payment.service';
import { VnpayService } from './vnpay.service';
import { OrderLockService } from '../orders/order-lock.service';
import { PaymentStatus } from '@app/common/enums/payment-status.enum';
import { PaymentMethod } from '@app/common/enums/payment-method.enum';
import { OrderStatus } from '@app/common/enums/order-status.enum';

describe('PaymentService & VnpayService - VNPAY Checksum, IPN Security, Idempotency & Refund 2.1.0', () => {
  let paymentService: PaymentService;
  let vnpayService: VnpayService;
  let orderLockService: OrderLockService;
  let mockPaymentRepo: any;
  let mockOrderRepo: any;
  let mockNotificationsGateway: any;
  let mockDiscordService: any;
  let mockConfigService: any;

  const envMap: Record<string, string> = {
    VNPAY_TMN_CODE: 'TESTTMN1',
    VNPAY_HASH_SECRET: 'SUPERSECRETKEYFORVNPAYTEST123456',
    VNPAY_URL: 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
    VNPAY_RETURN_URL: 'http://localhost:4000/apis/v1/payment/vnpay/return',
    VNPAY_REFUND_MOCK: 'true',
    FRONTEND_URL: 'http://localhost:3000',
  };

  // Helper tạo chữ ký hợp lệ cho payload IPN từ VNPAY dựa trên đúng logic buildPaymentUrl/verifyChecksum
  const signVnpayQuery = (params: Record<string, any>) => {
    const url = vnpayService.buildPaymentUrl(
      { code: params.vnp_TxnRef, finalAmount: Number(params.vnp_Amount) / 100 },
      '127.0.0.1',
    );
    // Dùng crypto trực tiếp qua verifyChecksum? Không, tự ký chuẩn theo cùng secret
    const crypto = require('crypto');
    const sorted: Record<string, string> = {};
    Object.keys(params)
      .sort()
      .forEach((k) => {
        if (params[k] !== undefined && params[k] !== null && params[k] !== '') {
          sorted[k] = encodeURIComponent(String(params[k])).replace(/%20/g, '+');
        }
      });
    const signData = qs.stringify(sorted, { encode: false });
    const secureHash = crypto
      .createHmac('sha512', envMap.VNPAY_HASH_SECRET)
      .update(Buffer.from(signData, 'utf-8'))
      .digest('hex');
    expect(url).toContain('vnp_SecureHash=');
    return { ...params, vnp_SecureHash: secureHash };
  };

  beforeEach(() => {
    mockConfigService = {
      get: jest.fn((key: string) => envMap[key]),
    };

    vnpayService = new VnpayService(mockConfigService);

    mockPaymentRepo = {
      create: jest.fn((data: any) => ({ ...data })),
      save: jest.fn(async (data: any) => ({ id: 'pay-uuid-1', ...data })),
      findOne: jest.fn(),
    };

    mockOrderRepo = {
      findOne: jest.fn(),
      save: jest.fn(async (data: any) => data),
    };

    mockNotificationsGateway = {
      notifyUserOrderStatus: jest.fn(),
    };

    mockDiscordService = {
      sendOrder: jest.fn(),
    };

    orderLockService = new OrderLockService();

    paymentService = new PaymentService(
      mockPaymentRepo,
      mockOrderRepo,
      vnpayService,
      mockNotificationsGateway,
      mockDiscordService,
      mockConfigService,
      orderLockService,
    );
  });

  // =========================================================================
  // 1. KIỂM THỬ CHỮ KÝ CHECKSUM HMAC-SHA512 VNPAY
  // =========================================================================
  describe('1. Kiểm thử VnpayService (buildPaymentUrl & verifyChecksum)', () => {
    it('phải sinh URL hợp lệ và xác thực đúng chữ ký HMAC-SHA512, đồng thời phát hiện nếu bị sửa số tiền', () => {
      const paymentUrl = vnpayService.buildPaymentUrl(
        { code: 'ORD-999001', finalAmount: 350000 },
        '127.0.0.1',
      );
      const queryStr = paymentUrl.split('?')[1];
      const parsedQuery = qs.parse(queryStr) as Record<string, any>;

      // Phải có vnp_ExpireDate (hạn 15 phút chuẩn VNPAY 2.1.0)
      expect(parsedQuery.vnp_ExpireDate).toBeDefined();
      expect(String(parsedQuery.vnp_ExpireDate).length).toBe(14);

      // Chữ ký nguyên bản phải hợp lệ
      expect(vnpayService.verifyChecksum(parsedQuery).isValid).toBe(true);

      // Kẻ gian sửa số tiền từ 35000000 xuống 100000 -> Checksum phải thất bại
      const tampered = { ...parsedQuery, vnp_Amount: '100000' };
      expect(vnpayService.verifyChecksum(tampered).isValid).toBe(false);
    });
  });

  // =========================================================================
  // 2. KIỂM THỬ WEBHOOK IPN (SECURITY, AMOUNT RECONCILIATION & IDEMPOTENCY)
  // =========================================================================
  describe('2. Kiểm thử VNPAY IPN Webhook (97, 01, 04, 02, 00, Failed)', () => {
    it('phải trả về RspCode 97 khi chữ ký Checksum không hợp lệ', async () => {
      const res = await paymentService.handleVnpayIpn({
        vnp_TxnRef: 'ORD-100',
        vnp_Amount: '25000000',
        vnp_ResponseCode: '00',
        vnp_SecureHash: 'INVALID_HASH_123',
      });

      expect(res).toEqual({ RspCode: '97', Message: 'Checksum failed' });
      expect(mockOrderRepo.findOne).not.toHaveBeenCalled();
    });

    it('phải trả về RspCode 01 khi không tìm thấy mã đơn hàng', async () => {
      mockOrderRepo.findOne.mockResolvedValue(null);
      const signed = signVnpayQuery({
        vnp_TxnRef: 'ORD-NOT-FOUND',
        vnp_Amount: '25000000',
        vnp_ResponseCode: '00',
      });

      const res = await paymentService.handleVnpayIpn(signed);
      expect(res).toEqual({ RspCode: '01', Message: 'Order not found' });
    });

    it('phải trả về RspCode 04 khi số tiền VNPAY gửi sang không khớp với finalAmount của đơn hàng', async () => {
      mockOrderRepo.findOne.mockResolvedValue({
        id: 'ord-1',
        code: 'ORD-100',
        finalAmount: 250000,
        paymentStatus: PaymentStatus.UNPAID,
      });

      const signed = signVnpayQuery({
        vnp_TxnRef: 'ORD-100',
        vnp_Amount: '10000000', // Kỳ vọng 25000000
        vnp_ResponseCode: '00',
      });

      const res = await paymentService.handleVnpayIpn(signed);
      expect(res).toEqual({ RspCode: '04', Message: 'Invalid amount' });
    });

    it('phải trả về RspCode 02 (Idempotency) khi VNPAY gửi lại cùng mã vnp_TransactionNo đã thanh toán trước đó (KHÔNG refund nhầm)', async () => {
      const refundSpy = jest.spyOn(vnpayService, 'refundTransaction');
      mockOrderRepo.findOne.mockResolvedValue({
        id: 'ord-1',
        code: 'ORD-100',
        finalAmount: 250000,
        paymentStatus: PaymentStatus.PAID,
        status: OrderStatus.CONFIRMED,
      });
      mockPaymentRepo.findOne.mockResolvedValue({
        id: 'pay-orig-1',
        transactionNo: 'TXN_ORIG_111',
        status: PaymentStatus.PAID,
      });

      const signed = signVnpayQuery({
        vnp_TxnRef: 'ORD-100',
        vnp_Amount: '25000000',
        vnp_ResponseCode: '00',
        vnp_TransactionNo: 'TXN_ORIG_111', // Trùng mã giao dịch gốc -> Idempotent Replay
      });

      const res = await paymentService.handleVnpayIpn(signed);
      expect(res).toEqual({ RspCode: '02', Message: 'Order already confirmed' });
      expect(refundSpy).not.toHaveBeenCalled();
      expect(mockOrderRepo.save).not.toHaveBeenCalled();
    });

    it('phải phát hiện Double-Payment (khác vnp_TransactionNo trên đơn đã PAID) và TỰ ĐỘNG gọi VNPAY Refund cho giao dịch thừa', async () => {
      const refundSpy = jest.spyOn(vnpayService, 'refundTransaction');
      mockOrderRepo.findOne.mockResolvedValue({
        id: 'ord-1',
        code: 'ORD-100',
        finalAmount: 250000,
        paymentStatus: PaymentStatus.PAID,
        status: OrderStatus.CONFIRMED,
      });
      mockPaymentRepo.findOne.mockResolvedValue({
        id: 'pay-orig-1',
        transactionNo: 'TXN_ORIG_111',
        status: PaymentStatus.PAID,
      });

      const signed = signVnpayQuery({
        vnp_TxnRef: 'ORD-100',
        vnp_Amount: '25000000',
        vnp_ResponseCode: '00',
        vnp_TransactionNo: 'TXN_DUPLICATE_999', // Khác mã giao dịch gốc -> Khách bị trừ tiền 2 lần!
        vnp_BankCode: 'NCB',
        vnp_PayDate: '20261208180500',
      });

      const res = await paymentService.handleVnpayIpn(signed);

      expect(res).toEqual({
        RspCode: '02',
        Message: 'Duplicate payment detected and auto-refunded',
      });
      expect(refundSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          orderCode: 'ORD-100',
          amount: 250000,
          transactionNo: 'TXN_DUPLICATE_999',
          createBy: 'SYSTEM_AUTO_REFUND',
        }),
      );
      expect(mockPaymentRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: PaymentStatus.REFUNDED,
          transactionNo: 'TXN_DUPLICATE_999',
        }),
      );
      expect(mockDiscordService.sendOrder).toHaveBeenCalledWith(
        'WARN',
        expect.stringContaining('DOUBLE-PAYMENT AUTO-REFUND'),
        'PaymentService',
      );
    });

    it('phải cập nhật Payment = PAID, Order = CONFIRMED và bắn Socket + Discord khi vnp_ResponseCode === 00', async () => {
      const order = {
        id: 'ord-1',
        code: 'ORD-100',
        finalAmount: 250000,
        paymentStatus: PaymentStatus.UNPAID,
        status: OrderStatus.PENDING,
        user: { id: 'user-1' },
      };
      mockOrderRepo.findOne.mockResolvedValue(order);
      mockPaymentRepo.findOne.mockResolvedValue(null);

      const signed = signVnpayQuery({
        vnp_TxnRef: 'ORD-100',
        vnp_Amount: '25000000',
        vnp_ResponseCode: '00',
        vnp_TransactionNo: '14567890',
        vnp_BankCode: 'NCB',
        vnp_PayDate: '20261208173000',
      });

      const res = await paymentService.handleVnpayIpn(signed);

      expect(res).toEqual({ RspCode: '00', Message: 'Confirm Success' });
      expect(order.paymentStatus).toBe(PaymentStatus.PAID);
      expect(order.status).toBe(OrderStatus.CONFIRMED);
      expect(mockPaymentRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: PaymentStatus.PAID,
          transactionNo: '14567890',
          bankCode: 'NCB',
        }),
      );
      expect(mockNotificationsGateway.notifyUserOrderStatus).toHaveBeenCalledWith(
        'user-1',
        order,
        OrderStatus.PENDING,
      );
      expect(mockDiscordService.sendOrder).toHaveBeenCalledTimes(1);
    });

    it('phải đánh dấu Payment = FAILED khi khách hủy giao dịch tại cổng VNPAY (vnp_ResponseCode === 24)', async () => {
      const order = {
        id: 'ord-2',
        code: 'ORD-200',
        finalAmount: 180000,
        paymentStatus: PaymentStatus.UNPAID,
        status: OrderStatus.PENDING,
      };
      mockOrderRepo.findOne.mockResolvedValue(order);
      mockPaymentRepo.findOne.mockResolvedValue(null);

      const signed = signVnpayQuery({
        vnp_TxnRef: 'ORD-200',
        vnp_Amount: '18000000',
        vnp_ResponseCode: '24',
      });

      const res = await paymentService.handleVnpayIpn(signed);
      expect(res).toEqual({ RspCode: '00', Message: 'Confirm Success' });
      expect(order.paymentStatus).toBe(PaymentStatus.FAILED);
      expect(order.status).toBe(OrderStatus.PENDING);
    });
  });

  // =========================================================================
  // 3. KIỂM THỬ LUỒNG HOÀN TIỀN VNPAY (REFUND ORDER PAYMENT)
  // =========================================================================
  describe('3. Kiểm thử hoàn tiền VNPAY (refundOrderPayment)', () => {
    it('phải gọi VNPAY Refund API 2.1.0, lưu bản ghi Payment REFUNDED và gửi thông báo Discord cho đơn PAID', async () => {
      const paidOrder = {
        id: 'ord-paid-1',
        code: 'ORD-300',
        finalAmount: 320000,
        paymentMethod: PaymentMethod.VNPAY,
        paymentStatus: PaymentStatus.PAID,
        createdAt: new Date('2026-12-08T10:00:00Z'),
      } as any;

      mockPaymentRepo.findOne.mockResolvedValue({
        id: 'pay-orig-1',
        transactionNo: '14567899',
        bankCode: 'NCB',
        paidAt: new Date('2026-12-08T10:05:00Z'),
      });

      const result = await paymentService.refundOrderPayment(
        paidOrder,
        'user-1',
        '127.0.0.1',
        'Khách hủy đơn trước khi giao',
      );

      expect(result.gatewayResult.success).toBe(true);
      expect(result.gatewayResult.responseCode).toBe('00');
      expect(mockPaymentRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          status: PaymentStatus.REFUNDED,
          amount: 320000,
          transactionNo: '14567899',
          bankCode: 'NCB',
        }),
      );
      expect(mockDiscordService.sendOrder).toHaveBeenCalledWith(
        'WARN',
        expect.stringContaining('REFUND VNPAY'),
        'PaymentService',
      );
    });

    it('phải chặn Double-Refund nếu đơn đã REFUNDED hoặc từ chối nếu đơn chưa thanh toán (UNPAID)', async () => {
      await expect(
        paymentService.refundOrderPayment(
          {
            id: 'ord-ref',
            code: 'ORD-301',
            paymentStatus: PaymentStatus.REFUNDED,
          } as any,
          'user-1',
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        paymentService.refundOrderPayment(
          {
            id: 'ord-unpaid',
            code: 'ORD-302',
            paymentStatus: PaymentStatus.UNPAID,
          } as any,
          'user-1',
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
