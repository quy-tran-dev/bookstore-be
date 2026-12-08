import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import * as qs from 'qs';
import axios from 'axios';

export interface VnpayRefundParams {
  orderCode: string;
  amount: number;
  transactionNo?: string | null;
  transactionDate?: Date | null;
  createBy: string;
  ipAddr?: string;
  reason?: string;
}

export interface VnpayRefundResult {
  success: boolean;
  responseCode: string;
  message: string;
  requestId: string;
  transactionNo: string;
  mocked: boolean;
  rawResponse: Record<string, any>;
}

@Injectable()
export class VnpayService {
  private readonly logger = new Logger(VnpayService.name);

  constructor(private readonly configService: ConfigService) {}

  // Format ngày giờ theo chuẩn VNPAY: YYYYMMDDHHmmss (Múi giờ GMT+7)
  public formatVnpayDate(date: Date = new Date()): string {
    const utc = date.getTime() + date.getTimezoneOffset() * 60000;
    const vnTime = new Date(utc + 3600000 * 7);
    const pad = (n: number) => n.toString().padStart(2, '0');
    const year = vnTime.getFullYear();
    const month = pad(vnTime.getMonth() + 1);
    const day = pad(vnTime.getDate());
    const hours = pad(vnTime.getHours());
    const minutes = pad(vnTime.getMinutes());
    const seconds = pad(vnTime.getSeconds());
    return `${year}${month}${day}${hours}${minutes}${seconds}`;
  }

  // Sắp xếp các tham số theo thứ tự Alphabet (A-Z) chuẩn VNPAY
  private sortObject(obj: Record<string, any>): Record<string, string> {
    const sorted: Record<string, string> = {};
    const str: string[] = [];
    for (const key in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        str.push(encodeURIComponent(key));
      }
    }
    str.sort();
    for (let key = 0; key < str.length; key++) {
      const currentKey = str[key];
      const val = obj[currentKey];
      if (val !== undefined && val !== null && val !== '') {
        sorted[currentKey] = encodeURIComponent(String(val)).replace(
          /%20/g,
          '+',
        );
      }
    }
    return sorted;
  }

  // Sinh URL thanh toán VNPAY
  public buildPaymentUrl(
    order: { code?: string; finalAmount?: number },
    ipAddr: string,
    bankCode?: string,
    locale: string = 'vn',
  ): string {
    const tmnCode =
      this.configService.get<string>('VNPAY_TMN_CODE') || 'FW8G5HR8';
    const secretKey =
      this.configService.get<string>('VNPAY_HASH_SECRET') ||
      'JKOUZZXGUEDPQFQZCVFVVCBRXYPNZOOB';
    const vnpUrl =
      this.configService.get<string>('VNPAY_URL') ||
      'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html';
    const returnUrl =
      this.configService.get<string>('VNPAY_RETURN_URL') ||
      'http://localhost:1234/apis/v1/payment/vnpay/return';

    const now = new Date();
    const createDate = this.formatVnpayDate(now);
    // Hạn thanh toán 15 phút theo chuẩn VNPAY 2.1.0 để link cũ tự hết hiệu lực
    const expireDate = this.formatVnpayDate(
      new Date(now.getTime() + 15 * 60 * 1000),
    );
    const amount = Math.round(Number(order.finalAmount || 0) * 100);

    let vnpParams: Record<string, any> = {
      vnp_Version: '2.1.0',
      vnp_Command: 'pay',
      vnp_TmnCode: tmnCode,
      vnp_Locale: locale || 'vn',
      vnp_CurrCode: 'VND',
      vnp_TxnRef: order.code,
      vnp_OrderInfo: `Thanh toan don hang ${order.code}`,
      vnp_OrderType: 'other',
      vnp_Amount: amount,
      vnp_ReturnUrl: returnUrl,
      vnp_IpAddr: ipAddr || '127.0.0.1',
      vnp_CreateDate: createDate,
      vnp_ExpireDate: expireDate,
    };

    if (bankCode) {
      vnpParams.vnp_BankCode = bankCode;
    }

    vnpParams = this.sortObject(vnpParams);

    const signData = qs.stringify(vnpParams, { encode: false });
    const hmac = crypto.createHmac('sha512', secretKey);
    const signed = hmac.update(Buffer.from(signData, 'utf-8')).digest('hex');

    vnpParams['vnp_SecureHash'] = signed;

    const paymentUrl = `${vnpUrl}?${qs.stringify(vnpParams, { encode: false })}`;
    this.logger.log(`Tạo URL VNPAY cho đơn hàng ${order.code} thành công`);
    return paymentUrl;
  }

  // Xác thực chữ ký dữ liệu phản hồi (IPN & Return URL)
  public verifyChecksum(query: Record<string, any>): {
    isValid: boolean;
    data: Record<string, any>;
  } {
    const secretKey =
      this.configService.get<string>('VNPAY_HASH_SECRET') ||
      'JKOUZZXGUEDPQFQZCVFVVCBRXYPNZOOB';
    const vnpParams = { ...query };
    const secureHash = vnpParams['vnp_SecureHash'];

    delete vnpParams['vnp_SecureHash'];
    delete vnpParams['vnp_SecureHashType'];

    const sortedParams = this.sortObject(vnpParams);
    const signData = qs.stringify(sortedParams, { encode: false });
    const hmac = crypto.createHmac('sha512', secretKey);
    const signed = hmac.update(Buffer.from(signData, 'utf-8')).digest('hex');

    const isValid = secureHash === signed;
    if (!isValid) {
      this.logger.warn(
        `Sai checksum VNPAY: Nhận được [${secureHash}], tính toán [${signed}]`,
      );
    }
    return { isValid, data: vnpParams };
  }

  /**
   * Hoàn tiền giao dịch VNPAY theo chuẩn API 2.1.0 (vnp_Command = 'refund', TransactionType = '02' hoàn toàn phần).
   * - Ký chữ ký HMAC-SHA512 nối bằng ký tự '|' đúng đặc tả VNPAY 2.1.0 Refund.
   * - Mặc định bật chế độ mô phỏng an toàn (VNPAY_REFUND_MOCK !== 'false') khi chưa cấu hình merchant thật,
   *   giúp quá trình test/demo hủy đơn hoàn tiền luôn hoạt động ổn định.
   */
  public async refundTransaction(
    params: VnpayRefundParams,
  ): Promise<VnpayRefundResult> {
    const tmnCode =
      this.configService.get<string>('VNPAY_TMN_CODE') || 'FW8G5HR8';
    const secretKey =
      this.configService.get<string>('VNPAY_HASH_SECRET') ||
      'JKOUZZXGUEDPQFQZCVFVVCBRXYPNZOOB';
    const refundUrl =
      this.configService.get<string>('VNPAY_REFUND_URL') ||
      'https://sandbox.vnpayment.vn/merchant_webapi/api/transaction';
    const useMock =
      (this.configService.get<string>('VNPAY_REFUND_MOCK') ?? 'true') !==
      'false';

    const requestId = `REF-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const createDate = this.formatVnpayDate(new Date());
    const transactionDate = this.formatVnpayDate(
      params.transactionDate || new Date(),
    );
    const amount = Math.round(Number(params.amount || 0) * 100);
    const transactionNo = params.transactionNo || '0';
    const orderInfo =
      params.reason || `Hoan tien don hang ${params.orderCode}`;
    const ipAddr = params.ipAddr || '127.0.0.1';

    // Đặc tả VNPAY 2.1.0 Refund checksum nối theo đúng thứ tự trường ngăn cách bởi '|'
    const dataToSign = [
      requestId,
      '2.1.0',
      'refund',
      tmnCode,
      '02', // 02 = Hoàn tiền toàn phần (Full Refund)
      params.orderCode,
      String(amount),
      transactionNo,
      transactionDate,
      params.createBy,
      createDate,
      ipAddr,
      orderInfo,
    ].join('|');

    const secureHash = crypto
      .createHmac('sha512', secretKey)
      .update(Buffer.from(dataToSign, 'utf-8'))
      .digest('hex');

    const payload = {
      vnp_RequestId: requestId,
      vnp_Version: '2.1.0',
      vnp_Command: 'refund',
      vnp_TmnCode: tmnCode,
      vnp_TransactionType: '02',
      vnp_TxnRef: params.orderCode,
      vnp_Amount: amount,
      vnp_TransactionNo: transactionNo,
      vnp_TransactionDate: transactionDate,
      vnp_CreateBy: params.createBy,
      vnp_CreateDate: createDate,
      vnp_IpAddr: ipAddr,
      vnp_OrderInfo: orderInfo,
      vnp_SecureHash: secureHash,
    };

    if (useMock) {
      const mockResponse = {
        vnp_ResponseId: requestId,
        vnp_Command: 'refund',
        vnp_ResponseCode: '00',
        vnp_Message: 'Refund Success (Sandbox Mock)',
        vnp_TmnCode: tmnCode,
        vnp_TxnRef: params.orderCode,
        vnp_Amount: amount,
        vnp_TransactionNo: transactionNo,
        vnp_PayDate: createDate,
      };
      this.logger.log(
        `[MOCK] Hoàn tiền VNPAY thành công cho đơn [${params.orderCode}] - Số tiền: ${params.amount} VNĐ`,
      );
      return {
        success: true,
        responseCode: '00',
        message: mockResponse.vnp_Message,
        requestId,
        transactionNo,
        mocked: true,
        rawResponse: mockResponse,
      };
    }

    try {
      const response = await axios.post(refundUrl, payload, {
        headers: { 'Content-Type': 'application/json' },
        timeout: 15000,
      });
      const resData = response.data || {};
      const responseCode = String(resData.vnp_ResponseCode || '99');
      const success = responseCode === '00';

      return {
        success,
        responseCode,
        message:
          resData.vnp_Message ||
          (success ? 'Hoàn tiền VNPAY thành công' : 'Hoàn tiền VNPAY thất bại'),
        requestId,
        transactionNo: String(resData.vnp_TransactionNo || transactionNo),
        mocked: false,
        rawResponse: resData,
      };
    } catch (error: any) {
      this.logger.error(
        `Lỗi gọi VNPAY Refund API cho đơn [${params.orderCode}]: ${error?.message || error}`,
      );
      return {
        success: false,
        responseCode: '99',
        message: `Không thể kết nối cổng hoàn tiền VNPAY: ${error?.message || 'Unknown error'}`,
        requestId,
        transactionNo,
        mocked: false,
        rawResponse: { error: error?.message || String(error) },
      };
    }
  }
}
