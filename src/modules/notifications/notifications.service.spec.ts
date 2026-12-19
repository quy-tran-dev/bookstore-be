jest.mock('uuid', () => ({
  v7: () => '019a0000-0000-7000-8000-000000000777',
}));

import { NotFoundException } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import {
  NotificationTargetRole,
  NotificationType,
} from '@app/common/enums/notification-type.enum';

describe('NotificationsService - Kiểm thử lưu trữ thông báo DB + Socket.IO & Chống IDOR', () => {
  let service: NotificationsService;
  let mockQb: any;
  let mockRepo: any;
  let mockGateway: any;

  beforeEach(() => {
    mockQb = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn(),
    };

    mockRepo = {
      create: jest.fn((payload) => ({
        id: 'notif-uuid-1',
        createdAt: new Date(),
        ...payload,
      })),
      save: jest.fn(async (entity) => entity),
      findOne: jest.fn(),
      findAndCount: jest.fn(async () => [[], 0]),
      count: jest.fn(async () => 0),
      createQueryBuilder: jest.fn(() => mockQb),
    };

    mockGateway = {
      emitUserNotification: jest.fn(),
      emitAdminNotification: jest.fn(),
    };

    service = new NotificationsService(mockRepo, mockGateway);
  });

  it('notifyUser phải lưu thông báo vào DB trước rồi mới bắn Socket tới user room (kèm legacyEvent)', async () => {
    const saved = await service.notifyUser({
      recipientId: 'user-1',
      type: NotificationType.ORDER_CREATED,
      title: 'Đặt hàng thành công',
      message: 'Đơn hàng ORD-001 đã được tạo.',
      metadata: { orderCode: 'ORD-001' },
      actorId: 'user-1',
      legacyEvent: {
        event: 'order_created_success',
        payload: { orderCode: 'ORD-001' },
      },
    });

    expect(mockRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientId: 'user-1',
        targetRole: NotificationTargetRole.CUSTOMER,
        type: NotificationType.ORDER_CREATED,
        isRead: false,
      }),
    );
    expect(mockRepo.save).toHaveBeenCalled();
    expect(mockGateway.emitUserNotification).toHaveBeenCalledWith(
      'user-1',
      saved,
      { event: 'order_created_success', payload: { orderCode: 'ORD-001' } },
    );
  });

  it('notifyAdmin phải lưu hộp thư vận hành (targetRole = ADMIN, recipientId = null) và phát tới admin_room', async () => {
    const saved = await service.notifyAdmin({
      type: NotificationType.EMBEDDING_FAILED,
      title: 'Lỗi đồng bộ AI Embedding',
      message: 'Không thể tạo vector cho sách Clean Code',
      metadata: { productId: 'prod-1' },
    });

    expect(mockRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientId: null,
        targetRole: NotificationTargetRole.ADMIN,
        type: NotificationType.EMBEDDING_FAILED,
      }),
    );
    expect(mockGateway.emitAdminNotification).toHaveBeenCalledWith(
      saved,
      undefined,
    );
  });

  it('getUserNotifications phải phân trang đúng, hỗ trợ lọc isRead/type và trả về unreadCount', async () => {
    mockRepo.findAndCount.mockResolvedValueOnce([
      [{ id: 'n-1', title: 'Đơn hàng mới', isRead: false }],
      15,
    ]);
    mockRepo.count.mockResolvedValueOnce(4);

    const res = await service.getUserNotifications('user-1', {
      page: 2,
      limit: 10,
      isRead: false,
      type: NotificationType.ORDER_CREATED,
    });

    expect(mockRepo.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          recipientId: 'user-1',
          targetRole: NotificationTargetRole.CUSTOMER,
          isRead: false,
          type: NotificationType.ORDER_CREATED,
        },
        skip: 10,
        take: 10,
      }),
    );
    expect(res.unreadCount).toBe(4);
    expect(res.pagination).toEqual({
      total: 15,
      page: 2,
      limit: 10,
      totalPages: 2,
    });
  });

  it('markAsReadForUser phải đánh dấu đã đọc với đúng chủ sở hữu và chặn IDOR (ném NotFoundException với user khác)', async () => {
    mockRepo.findOne.mockResolvedValueOnce({
      id: 'notif-1',
      recipientId: 'user-1',
      isRead: false,
      readAt: null,
    });

    const updated = await service.markAsReadForUser('notif-1', 'user-1');
    expect(updated.isRead).toBe(true);
    expect(updated.readAt).toBeInstanceOf(Date);
    expect(updated.updateBy).toBe('user-1');

    // User khác cố tình đánh dấu thông báo không thuộc sở hữu
    mockRepo.findOne.mockResolvedValueOnce(null);
    await expect(
      service.markAsReadForUser('notif-1', 'other-user'),
    ).rejects.toThrow(NotFoundException);
  });

  it('markAllAsReadForUser & deleteForUser phải thực thi đúng điều kiện lọc theo recipientId', async () => {
    mockQb.execute.mockResolvedValueOnce({ affected: 3 });
    const markAll = await service.markAllAsReadForUser('user-1');
    expect(markAll.updatedCount).toBe(3);

    mockQb.execute.mockResolvedValueOnce({ affected: 1 });
    await expect(
      service.deleteForUser('notif-1', 'user-1'),
    ).resolves.toBeUndefined();

    mockQb.execute.mockResolvedValueOnce({ affected: 0 });
    await expect(
      service.deleteForUser('notif-1', 'other-user'),
    ).rejects.toThrow(NotFoundException);
  });
});
