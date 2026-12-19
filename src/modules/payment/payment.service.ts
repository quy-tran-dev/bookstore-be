import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { Payment } from './entities/payment.entity';
import { Order } from '../orders/entities/order.entity';
import { VnpayService } from './vnpay.service';
import { NotificationsGateway } from '../notifications/notifications.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '@app/common/enums/notification-type.enum';
import { DiscordService } from '../discord/discord.service';
import { PaymentMethod } from '@app/common/enums/payment-method.enum';
import { PaymentStatus } from '@app/common/enums/payment-status.enum';
import { OrderStatus } from '@app/common/enums/order-status.enum';
import { CreateVnpayUrlDto } from './dto/create-vnpay-url.dto';
import { OrderLockService } from '../orders/order-lock.service';
import type { Response } from 'express';

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);

  constructor(
    @InjectRepository(Payment)
    private readonly paymentRepo: Repository<Payment>,
    @InjectRepository(Order)
    private readonly orderRepo: Repository<Order>,
    private readonly vnpayService: VnpayService,
    private readonly notificationsGateway: NotificationsGateway,
    private readonly discordService: DiscordService,
    private readonly configService: ConfigService,
    @Optional() private readonly orderLockService?: OrderLockService,
    @Optional()
    private readonly notificationsService?: NotificationsService,
  ) {}

  // ==========================================
  // 1. TẠO URL THANH TOÁN VNPAY CHO ĐƠN HÀNG
  // ==========================================
  async createVnpayPaymentUrl(
    dto: CreateVnpayUrlDto,
    userId: string,
    ipAddr: string,
  ) {
    const order = await this.orderRepo.findOne({
      where: { id: dto.orderId },
      relations: { user: true },
    });

    if (!order) {
      throw new NotFoundException('Đơn hàng không tồn tại');
    }

    if (order.user?.id && order.user.id !== userId) {
      throw new ForbiddenException(
        'Bạn không có quyền thanh toán đơn hàng này',
      );
    }

    if (order.paymentStatus === PaymentStatus.PAID) {
      throw new BadRequestException('Đơn hàng này đã được thanh toán rồi');
    }

    if (order.status === OrderStatus.CANCELLED) {
      throw new BadRequestException('Đơn hàng đã bị hủy, không thể thanh toán');
    }

    // Ghi nhận một lượt thanh toán mới ở trạng thái UNPAID
    const payment = this.paymentRepo.create({
      order: { id: order.id } as Order,
      amount: order.finalAmount || 0,
      method: PaymentMethod.VNPAY,
      status: PaymentStatus.UNPAID,
      createBy: userId,
    });
    await this.paymentRepo.save(payment);

    // Cập nhật phương thức thanh toán của đơn sang VNPAY nếu trước đó chưa phải
    if (order.paymentMethod !== PaymentMethod.VNPAY) {
      order.paymentMethod = PaymentMethod.VNPAY;
      await this.orderRepo.save(order);
    }

    // Sinh link VNPAY
    const paymentUrl = this.vnpayService.buildPaymentUrl(
      order,
      ipAddr,
      dto.bankCode,
      dto.language || 'vn',
    );

    return {
      orderCode: order.code,
      amount: order.finalAmount,
      paymentUrl,
    };
  }

  // ==========================================
  // 2. XỬ LÝ WEBHOOK IPN (SERVER-TO-SERVER)
  // ==========================================
  async handleVnpayIpn(query: Record<string, any>) {
    this.logger.log(`Nhận IPN từ VNPAY: ${JSON.stringify(query)}`);

    // 1. Kiểm tra chữ ký (Checksum)
    const { isValid, data } = this.vnpayService.verifyChecksum(query);
    if (!isValid) {
      this.logger.warn('IPN thất bại: Sai mã chữ ký (Checksum failed)');
      return { RspCode: '97', Message: 'Checksum failed' };
    }

    const orderCode = data.vnp_TxnRef;

    const processIpn = async () => {
      const vnpAmount = Number(data.vnp_Amount);
      const responseCode = data.vnp_ResponseCode;
      const transactionNo = data.vnp_TransactionNo;
      const bankCode = data.vnp_BankCode;
      const bankTranNo = data.vnp_BankTranNo;
      const cardType = data.vnp_CardType;
      const orderInfo = data.vnp_OrderInfo;
      const payDateStr = data.vnp_PayDate; // YYYYMMDDHHmmss

      // 2. Tìm đơn hàng theo vnp_TxnRef (orderCode)
      const order = await this.orderRepo.findOne({
        where: { code: orderCode },
        relations: { user: true },
      });

      if (!order) {
        this.logger.warn(`IPN thất bại: Không tìm thấy đơn hàng [${orderCode}]`);
        return { RspCode: '01', Message: 'Order not found' };
      }

      // 3. Kiểm tra số tiền đối soát (VNPAY tính amount * 100)
      const expectedAmount = Math.round(Number(order.finalAmount || 0) * 100);
      if (vnpAmount !== expectedAmount) {
        this.logger.warn(
          `IPN thất bại: Số tiền không khớp [Nhận: ${vnpAmount}, Kỳ vọng: ${expectedAmount}]`,
        );
        return { RspCode: '04', Message: 'Invalid amount' };
      }

      // Chuyển đổi chuỗi ngày vnp_PayDate sang Date object
      let paidAt: Date | null = null;
      if (payDateStr && payDateStr.length === 14) {
        const year = parseInt(payDateStr.substring(0, 4), 10);
        const month = parseInt(payDateStr.substring(4, 6), 10) - 1;
        const day = parseInt(payDateStr.substring(6, 8), 10);
        const hour = parseInt(payDateStr.substring(8, 10), 10);
        const minute = parseInt(payDateStr.substring(10, 12), 10);
        const second = parseInt(payDateStr.substring(12, 14), 10);
        paidAt = new Date(Date.UTC(year, month, day, hour - 7, minute, second));
      }

      // 4. Kiểm tra Idempotency & Phát hiện Double-Payment (Thanh toán trùng 2 lần thành công)
      if (order.paymentStatus === PaymentStatus.PAID) {
        const originalPaidPayment = await this.paymentRepo.findOne({
          where: { order: { id: order.id }, status: PaymentStatus.PAID },
          order: { createdAt: 'ASC' },
        });

        const isDuplicateCharge =
          responseCode === '00' &&
          Boolean(transactionNo) &&
          Boolean(originalPaidPayment?.transactionNo) &&
          originalPaidPayment!.transactionNo !== transactionNo;

        if (isDuplicateCharge) {
          this.logger.warn(
            `🚨 [DOUBLE-PAYMENT] Phát hiện giao dịch thừa [${transactionNo}] cho đơn [${orderCode}] đã thanh toán trước đó bằng [${originalPaidPayment!.transactionNo}]. Kích hoạt Auto-Refund!`,
          );

          const refundResult = await this.vnpayService.refundTransaction({
            orderCode,
            amount: Number(order.finalAmount || 0),
            transactionNo,
            transactionDate: paidAt || new Date(),
            createBy: 'SYSTEM_AUTO_REFUND',
            ipAddr: '127.0.0.1',
            reason: `Auto-Refund Duplicate Payment (${transactionNo}) for order ${orderCode}`,
          });

          const duplicateRefundRecord = this.paymentRepo.create({
            order: { id: order.id } as Order,
            amount: Number(order.finalAmount || 0),
            method: PaymentMethod.VNPAY,
            status: refundResult.success
              ? PaymentStatus.REFUNDED
              : PaymentStatus.FAILED,
            transactionNo,
            bankCode,
            bankTranNo,
            cardType,
            orderInfo: `[AUTO-REFUND DUPLICATE] Hoàn tiền giao dịch trùng ${transactionNo} cho đơn ${orderCode}`,
            paidAt: paidAt || new Date(),
            responseCode: refundResult.responseCode,
            rawResponse: {
              duplicateIpn: query,
              refundResult: refundResult.rawResponse,
            },
          });
          await this.paymentRepo.save(duplicateRefundRecord);

          this.discordService.sendOrder(
            'WARN',
            `🚨 **[DOUBLE-PAYMENT AUTO-REFUND]** Đơn hàng **${orderCode}** đã thanh toán (GD gốc: \`${originalPaidPayment!.transactionNo}\`) nhưng nhận thêm giao dịch thừa \`${transactionNo}\`. Hệ thống đã **${refundResult.success ? 'tự động hoàn tiền thành công' : 'gặp lỗi khi hoàn tiền, cần kiểm tra thủ công'}**!`,
            'PaymentService',
          );

          if (this.notificationsService) {
            void this.notificationsService.notifyAdmin({
              type: NotificationType.PAYMENT_REFUNDED,
              title: `Cảnh báo thanh toán trùng: ${orderCode}`,
              message: `Đơn hàng ${orderCode} nhận giao dịch thừa ${transactionNo} và đã ${refundResult.success ? 'tự động hoàn tiền thành công' : 'gặp lỗi khi hoàn tiền, cần kiểm tra thủ công'}.`,
              metadata: {
                orderId: order.id,
                orderCode,
                transactionNo,
                refundSuccess: refundResult.success,
              },
            });
          }

          return {
            RspCode: '02',
            Message: 'Duplicate payment detected and auto-refunded',
          };
        }

        this.logger.log(
          `IPN (Idempotent Replay): Đơn hàng [${orderCode}] đã được xác nhận thanh toán trước đó`,
        );
        return { RspCode: '02', Message: 'Order already confirmed' };
      }

      // 5. Ghi nhận chi tiết vào bảng Payment
      let payment = await this.paymentRepo.findOne({
        where: { order: { id: order.id }, status: PaymentStatus.UNPAID },
        order: { createdAt: 'DESC' },
      });

      if (!payment) {
        payment = this.paymentRepo.create({
          order: { id: order.id } as Order,
          amount: order.finalAmount || 0,
          method: PaymentMethod.VNPAY,
        });
      }

      payment.transactionNo = transactionNo;
      payment.bankCode = bankCode;
      payment.bankTranNo = bankTranNo;
      payment.cardType = cardType;
      payment.orderInfo = orderInfo;
      payment.paidAt = paidAt || new Date();
      payment.responseCode = responseCode;
      payment.rawResponse = query;

      const oldStatus = order.status as OrderStatus;

      if (responseCode === '00') {
        // --- THANH TOÁN THÀNH CÔNG ---
        payment.status = PaymentStatus.PAID;
        await this.paymentRepo.save(payment);

        order.paymentStatus = PaymentStatus.PAID;
        order.status = OrderStatus.CONFIRMED; // Tự động xác nhận đơn khi đã thanh toán thành công
        const savedOrder = await this.orderRepo.save(order);

        this.logger.log(
          `Thanh toán VNPAY THÀNH CÔNG cho đơn hàng: ${order.code}`,
        );

        // Lưu DB & Bắn Socket.io thông báo cho người dùng
        if (order.user?.id) {
          if (this.notificationsService) {
            void this.notificationsService.notifyUser({
              recipientId: order.user.id,
              type: NotificationType.PAYMENT_SUCCESS,
              title: 'Thanh toán VNPAY thành công',
              message: `Đơn hàng ${savedOrder.code} đã thanh toán thành công ${Number(order.finalAmount || 0).toLocaleString('vi-VN')}đ và được xác nhận.`,
              metadata: {
                orderId: savedOrder.id,
                orderCode: savedOrder.code,
                transactionNo,
                bankCode,
                oldStatus,
                newStatus: savedOrder.status,
              },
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
              order.user.id,
              savedOrder,
              oldStatus,
            );
          }
        }

        // Bắn thông báo Discord
        this.discordService.sendOrder(
          'INFO',
          ` 💳 **[VNPAY]** Đơn hàng **${order.code}** đã thanh toán thành công **${order.finalAmount?.toLocaleString('vi-VN')} VNĐ** (Mã GD: \`${transactionNo}\`, Ngân hàng: \`${bankCode}\`)`,
          'PaymentService',
        );

        return { RspCode: '00', Message: 'Confirm Success' };
      } else {
        // --- THANH TOÁN THẤT BẠI HOẶC KHÁCH HỦY ---
        payment.status = PaymentStatus.FAILED;
        await this.paymentRepo.save(payment);

        order.paymentStatus = PaymentStatus.FAILED;
        await this.orderRepo.save(order);

        this.logger.warn(
          `Thanh toán VNPAY THẤT BẠI cho đơn hàng: ${order.code}, ResponseCode: ${responseCode}`,
        );

        return { RspCode: '00', Message: 'Confirm Success' };
      }
    };

    // Bọc Redis Distributed Lock theo orderCode để xếp hàng tuần tự khi 2 IPN đổ về cùng lúc
    if (this.orderLockService && orderCode) {
      const token = await this.orderLockService.acquireLock(
        `payment:ipn:${orderCode}`,
        8000,
      );
      if (!token) {
        this.logger.warn(
          `IPN cho đơn [${orderCode}] đang được xử lý bởi luồng khác, yêu cầu VNPAY retry`,
        );
        return { RspCode: '99', Message: 'IPN is currently being processed' };
      }
      try {
        return await processIpn();
      } finally {
        await this.orderLockService.releaseLock(
          `payment:ipn:${orderCode}`,
          token,
        );
      }
    }

    return processIpn();
  }

  // ==========================================
  // 3. XỬ LÝ TRÌNH DUYỆT RETURN URL
  // ==========================================
  async handleVnpayReturn(query: Record<string, any>, res: Response) {
    const frontendUrl =
      this.configService.get<string>('FRONTEND_URL') || 'http://localhost:3000';

    const { isValid, data } = this.vnpayService.verifyChecksum(query);
    const orderCode = data.vnp_TxnRef || '';
    const responseCode = data.vnp_ResponseCode;

    if (!isValid) {
      this.logger.warn('Return URL: Checksum không hợp lệ');
      return res.redirect(
        `${frontendUrl}/order/payment-result?status=CHECKSUM_FAILED&code=${orderCode}`,
      );
    }

    if (responseCode === '00') {
      // Dự phòng nếu IPN chưa kịp chạy tới nơi
      const order = await this.orderRepo.findOne({
        where: { code: orderCode },
      });
      if (order && order.paymentStatus !== PaymentStatus.PAID) {
        order.paymentStatus = PaymentStatus.PAID;
        order.status =
          order.status === OrderStatus.PENDING
            ? OrderStatus.CONFIRMED
            : order.status;
        await this.orderRepo.save(order);
      }

      return res.redirect(
        `${frontendUrl}/order/payment-result?status=PAID&code=${orderCode}&amount=${Number(data.vnp_Amount || 0) / 100}`,
      );
    } else {
      return res.redirect(
        `${frontendUrl}/order/payment-result?status=FAILED&code=${orderCode}&responseCode=${responseCode}`,
      );
    }
  }

  // ==========================================
  // 4. HOÀN TIỀN ĐƠN HÀNG ĐÃ THANH TOÁN (REFUND VNPAY)
  // ==========================================
  async refundOrderPayment(
    order: Order,
    actorId: string,
    ipAddr: string = '127.0.0.1',
    reason?: string,
  ) {
    if (order.paymentStatus === PaymentStatus.REFUNDED) {
      throw new BadRequestException('Đơn hàng này đã được hoàn tiền trước đó.');
    }

    if (order.paymentStatus !== PaymentStatus.PAID) {
      throw new BadRequestException(
        'Chỉ có thể hoàn tiền cho đơn hàng đã thanh toán thành công.',
      );
    }

    // Tìm bản ghi giao dịch thanh toán thành công gốc để lấy mã giao dịch VNPAY & ngày thanh toán
    const paidPayment = await this.paymentRepo.findOne({
      where: { order: { id: order.id }, status: PaymentStatus.PAID },
      order: { createdAt: 'DESC' },
    });

    const refundResult = await this.vnpayService.refundTransaction({
      orderCode: order.code || order.id,
      amount: Number(order.finalAmount || 0),
      transactionNo: paidPayment?.transactionNo,
      transactionDate: paidPayment?.paidAt || order.createdAt,
      createBy: actorId || 'SYSTEM',
      ipAddr,
      reason: reason || `Hoàn tiền khi hủy đơn hàng ${order.code}`,
    });

    if (!refundResult.success) {
      throw new BadRequestException(
        `Hoàn tiền VNPAY thất bại (Mã lỗi ${refundResult.responseCode}): ${refundResult.message}`,
      );
    }

    // Lưu bản ghi hoàn tiền (Payment status = REFUNDED) để phục vụ đối soát kế toán
    const refundPaymentRecord = this.paymentRepo.create({
      order: { id: order.id } as Order,
      amount: Number(order.finalAmount || 0),
      method: (order.paymentMethod as PaymentMethod) || PaymentMethod.VNPAY,
      status: PaymentStatus.REFUNDED,
      transactionNo: refundResult.transactionNo,
      bankCode: paidPayment?.bankCode || null,
      orderInfo: reason || `Hoàn tiền đơn hàng ${order.code}`,
      paidAt: new Date(),
      responseCode: refundResult.responseCode,
      rawResponse: refundResult.rawResponse,
      createBy: actorId,
    });
    const savedRefundPayment = await this.paymentRepo.save(refundPaymentRecord);

    this.discordService.sendOrder(
      'WARN',
      ` 💸 **[REFUND VNPAY]** Đã hoàn tiền thành công **${Number(order.finalAmount || 0).toLocaleString('vi-VN')} VNĐ** cho đơn hàng **${order.code}** (Mã yêu cầu: \`${refundResult.requestId}\`)`,
      'PaymentService',
    );

    return {
      refundPayment: savedRefundPayment,
      gatewayResult: refundResult,
    };
  }
}
