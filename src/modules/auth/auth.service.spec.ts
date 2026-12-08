let mockUuidCounter = 0;
jest.mock('uuid', () => ({
  v4: () => `mock-jti-${++mockUuidCounter}`,
  v7: () => '019a0000-0000-7000-8000-000000000099',
}));

import {
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthService } from './auth.service';

describe('AuthService - JWT Security, Refresh Token Rotation (SHA-256 + jti + Reuse Detection) & isBlocked Guard', () => {
  let authService: AuthService;
  let mockUserRepo: any;
  let mockAuthRepo: any;
  let mockJwtService: any;
  let mockConfigService: any;
  let mockMailProducer: any;

  // Tạo chuỗi JWT giả lập dài > 180 ký tự có cùng 80 ký tự đầu (để chứng minh vá lỗi bcrypt 72-byte truncation)
  const sharedHeaderAndPayloadPrefix =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIwMTlhMDAwMC0wMDAwLTcwMDAtODAwMC0wMDAwMDAwMDAwMDEiLCJyb2xlIjoiQ1VTVE9NRVIi';

  beforeEach(() => {
    mockUuidCounter = 0;

    mockUserRepo = {
      findOne: jest.fn(),
      create: jest.fn((data: any) => ({ ...data })),
      save: jest.fn(async (user: any) => user),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    mockAuthRepo = {
      create: jest.fn((data: any) => ({ ...data })),
      save: jest.fn(async (data: any) => data),
    };

    mockJwtService = {
      signAsync: jest.fn(async (payload: any) => {
        if (payload.jti) {
          return `${sharedHeaderAndPayloadPrefix}.${payload.jti}.signature_tail_${payload.jti}`;
        }
        return `access_token_${payload.sub}`;
      }),
    };

    mockConfigService = {
      get: jest.fn((key: string) => {
        const map: Record<string, string> = {
          JWT_ACCESS_SECRET: 'test-access-secret',
          JWT_REFRESH_SECRET: 'test-refresh-secret',
          JWT_ACCESS_TIME: '3h',
          EXP_DEFAULT: '7d',
          WEBAUTHN_RPID: 'localhost',
          ORIGIN: 'http://localhost:3000',
        };
        return map[key];
      }),
    };

    mockMailProducer = {
      queueWelcomeEmail: jest.fn(),
      queueResetPassword: jest.fn(),
    };

    authService = new AuthService(
      mockUserRepo,
      mockAuthRepo,
      mockJwtService,
      mockConfigService,
      mockMailProducer,
    );
  });

  it('phải xoay vòng Refresh Token (sinh cặp Access + Refresh mới có jti riêng) và vô hiệu hóa token cũ nhờ SHA-256 pre-hash (vá lỗi bcrypt 72 bytes)', async () => {
    const user: any = {
      id: 'user-1',
      email: 'reader@bookstore.com',
      role: 'CUSTOMER',
      isVerified: true,
      isBlocked: false,
      hashedRefreshToken: null,
    };

    // Bước 1: Đăng nhập Google -> sinh RT_1
    mockUserRepo.findOne.mockResolvedValue(user);
    const loginResult = await authService.googleLogin({
      email: 'reader@bookstore.com',
      firstName: 'A',
      lastName: 'Nguyen',
      picture: '',
    } as any);

    const rt1 = loginResult.refreshToken;
    expect(rt1.length).toBeGreaterThan(100);
    expect(user.hashedRefreshToken).toBeTruthy();

    // Bước 2: Dùng RT_1 gọi refreshTokens -> phải trả về RT_2 khác hẳn RT_1
    const rotated = await authService.refreshTokens('user-1', rt1);
    const rt2 = rotated.refreshToken;
    expect(rt2).not.toBe(rt1);
    // Cả 2 token có 80 byte đầu giống hệt nhau (nếu không có SHA-256 thì bcrypt sẽ khớp nhầm!)
    expect(rt1.slice(0, 80)).toBe(rt2.slice(0, 80));

    // Bước 3: Kẻ gian tái sử dụng lại RT_1 cũ -> Reuse Detection phải chặn 401 VÀ thu hồi sạch phiên (hashedRefreshToken = null)
    await expect(authService.refreshTokens('user-1', rt1)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(mockUserRepo.update).toHaveBeenCalledWith('user-1', {
      hashedRefreshToken: null,
    });
  });

  it('phải chặn tài khoản bị khóa (isBlocked = true) ở cả Google Login, WebAuthn Passkey và Refresh Token', async () => {
    const blockedUser: any = {
      id: 'user-blocked',
      email: 'blocked@bookstore.com',
      role: 'CUSTOMER',
      isBlocked: true,
      hashedRefreshToken: 'some-hash',
      authenticators: [{ credentialId: 'cred-1' }],
    };
    mockUserRepo.findOne.mockResolvedValue(blockedUser);

    // 1. Chặn Google Login
    await expect(
      authService.googleLogin({
        email: 'blocked@bookstore.com',
        firstName: 'X',
        lastName: 'Y',
        picture: '',
      } as any),
    ).rejects.toThrow(ForbiddenException);

    // 2. Chặn WebAuthn Passkey Login
    await expect(
      authService.verifyLogin(
        'blocked@bookstore.com',
        { id: 'cred-1' },
        'challenge-123',
      ),
    ).rejects.toThrow(ForbiddenException);

    // 3. Chặn Refresh Token và tự động xóa phiên cũ
    await expect(
      authService.refreshTokens('user-blocked', 'any-refresh-token'),
    ).rejects.toThrow(ForbiddenException);
    expect(mockUserRepo.update).toHaveBeenCalledWith('user-blocked', {
      hashedRefreshToken: null,
    });
  });

  it('phải thu hồi toàn bộ Refresh Token cũ (hashedRefreshToken = null) khi người dùng đặt lại mật khẩu (resetPassword)', async () => {
    const user: any = {
      id: 'user-reset',
      email: 'reset@bookstore.com',
      resetPasswordToken: 'valid-reset-token',
      resetPasswordExpires: new Date(Date.now() + 10 * 60 * 1000),
      hashedRefreshToken: 'old-session-hash',
    };
    mockUserRepo.findOne.mockResolvedValue(user);

    const res = await authService.resetPassword({
      token: 'valid-reset-token',
      newPassword: 'NewStrongPassword123@',
    });

    expect(res.success).toBe(true);
    expect(user.hashedRefreshToken).toBeNull();
    expect(user.resetPasswordToken).toBeNull();
    expect(mockUserRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ hashedRefreshToken: null }),
    );
  });
});
