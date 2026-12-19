import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BaseService } from '@app/common/base/base.service';
import { Notification } from './entities/notification.entity';
import { NotificationTargetRole } from '@app/common/enums/notification-type.enum';
import { NotificationsGateway } from './notifications.gateway';
import { QueryNotificationDto } from './dto/query-notification.dto';
import {
  CreateAdminNotificationPayload,
  CreateUserNotificationPayload,
} from './interfaces/notification-payload.interface';

@Injectable()
export class NotificationsService extends BaseService<Notification> {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @InjectRepository(Notification)
    private readonly notificationRepo: Repository<Notification>,
    private readonly notificationsGateway: NotificationsGateway,
  ) {
    super(notificationRepo);
  }

  // ===========================================================================
  // 1. PERSIST FIRST -> EMIT REALTIME SECOND (KHÁCH HÀNG & ADMIN)
  // ===========================================================================

  async notifyUser(
    payload: CreateUserNotificationPayload,
  ): Promise<Notification | null> {
    if (!payload.recipientId) return null;

    try {
      const entity = this.notificationRepo.create({
        recipientId: payload.recipientId,
        targetRole: NotificationTargetRole.CUSTOMER,
        type: payload.type,
        title: payload.title,
        message: payload.message,
        metadata: payload.metadata ?? null,
        isRead: false,
        readAt: null,
        createBy: payload.actorId || 'SYSTEM',
      });

      const saved = await this.notificationRepo.save(entity);
      this.notificationsGateway.emitUserNotification(
        payload.recipientId,
        saved,
        payload.legacyEvent,
      );
      return saved;
    } catch (error: any) {
      this.logger.error(
        `Không thể lưu/gửi thông báo cho user [${payload.recipientId}]: ${error?.message || error}`,
      );
      return null;
    }
  }

  async notifyAdmin(
    payload: CreateAdminNotificationPayload,
  ): Promise<Notification | null> {
    try {
      const entity = this.notificationRepo.create({
        recipientId: null,
        targetRole: NotificationTargetRole.ADMIN,
        type: payload.type,
        title: payload.title,
        message: payload.message,
        metadata: payload.metadata ?? null,
        isRead: false,
        readAt: null,
        createBy: payload.actorId || 'SYSTEM',
      });

      const saved = await this.notificationRepo.save(entity);
      this.notificationsGateway.emitAdminNotification(
        saved,
        payload.legacyEvent,
      );
      return saved;
    } catch (error: any) {
      this.logger.error(
        `Không thể lưu/gửi thông báo cho Admin: ${error?.message || error}`,
      );
      return null;
    }
  }

  // ===========================================================================
  // 2. QUẢN LÝ HỘP THƯ THÔNG BÁO KHÁCH HÀNG (CHỐNG IDOR THEO recipientId)
  // ===========================================================================

  async getUserNotifications(userId: string, query: QueryNotificationDto) {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(
      BaseService.MAX_PAGINATION_LIMIT,
      Math.max(1, query.limit || 20),
    );
    const skip = (page - 1) * limit;

    const where: Record<string, any> = {
      recipientId: userId,
      targetRole: NotificationTargetRole.CUSTOMER,
    };
    if (query.isRead !== undefined) where.isRead = query.isRead;
    if (query.type) where.type = query.type;

    const [[data, total], unreadCount] = await Promise.all([
      this.notificationRepo.findAndCount({
        where,
        order: { createdAt: 'DESC', id: 'ASC' },
        skip,
        take: limit,
      }),
      this.notificationRepo.count({
        where: {
          recipientId: userId,
          targetRole: NotificationTargetRole.CUSTOMER,
          isRead: false,
        },
      }),
    ]);

    return {
      data,
      unreadCount,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async getUserUnreadCount(userId: string): Promise<{ unreadCount: number }> {
    const unreadCount = await this.notificationRepo.count({
      where: {
        recipientId: userId,
        targetRole: NotificationTargetRole.CUSTOMER,
        isRead: false,
      },
    });
    return { unreadCount };
  }

  async markAsReadForUser(id: string, userId: string): Promise<Notification> {
    const notification = await this.notificationRepo.findOne({
      where: {
        id,
        recipientId: userId,
        targetRole: NotificationTargetRole.CUSTOMER,
      },
    });

    if (!notification) {
      throw new NotFoundException('Không tìm thấy thông báo của bạn');
    }

    if (!notification.isRead) {
      notification.isRead = true;
      notification.readAt = new Date();
      notification.updateBy = userId;
      return this.notificationRepo.save(notification);
    }

    return notification;
  }

  async markAllAsReadForUser(
    userId: string,
  ): Promise<{ updatedCount: number }> {
    const now = new Date();
    const result = await this.notificationRepo
      .createQueryBuilder()
      .update()
      .set({
        isRead: true,
        readAt: now,
        updatedAt: now,
        updateBy: userId,
      })
      .where(
        'recipient_id = :userId AND target_role = :role AND is_read = false AND deleted_at IS NULL',
        { userId, role: NotificationTargetRole.CUSTOMER },
      )
      .execute();

    return { updatedCount: result.affected || 0 };
  }

  async deleteForUser(id: string, userId: string): Promise<void> {
    const now = new Date();
    const result = await this.notificationRepo
      .createQueryBuilder()
      .update()
      .set({
        deletedAt: now,
        updatedAt: now,
        deleteBy: userId,
      })
      .where(
        'id = :id AND recipient_id = :userId AND target_role = :role AND deleted_at IS NULL',
        { id, userId, role: NotificationTargetRole.CUSTOMER },
      )
      .execute();

    if (!result.affected) {
      throw new NotFoundException('Không tìm thấy thông báo của bạn');
    }
  }

  // ===========================================================================
  // 3. QUẢN LÝ HỘP THƯ THÔNG BÁO VẬN HÀNH ADMIN (targetRole = 'ADMIN')
  // ===========================================================================

  async getAdminNotifications(query: QueryNotificationDto) {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(
      BaseService.MAX_PAGINATION_LIMIT,
      Math.max(1, query.limit || 20),
    );
    const skip = (page - 1) * limit;

    const where: Record<string, any> = {
      targetRole: NotificationTargetRole.ADMIN,
    };
    if (query.isRead !== undefined) where.isRead = query.isRead;
    if (query.type) where.type = query.type;

    const [[data, total], unreadCount] = await Promise.all([
      this.notificationRepo.findAndCount({
        where,
        order: { createdAt: 'DESC', id: 'ASC' },
        skip,
        take: limit,
      }),
      this.notificationRepo.count({
        where: {
          targetRole: NotificationTargetRole.ADMIN,
          isRead: false,
        },
      }),
    ]);

    return {
      data,
      unreadCount,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async getAdminUnreadCount(): Promise<{ unreadCount: number }> {
    const unreadCount = await this.notificationRepo.count({
      where: {
        targetRole: NotificationTargetRole.ADMIN,
        isRead: false,
      },
    });
    return { unreadCount };
  }

  async markAsReadForAdmin(id: string, adminId: string): Promise<Notification> {
    const notification = await this.notificationRepo.findOne({
      where: {
        id,
        targetRole: NotificationTargetRole.ADMIN,
      },
    });

    if (!notification) {
      throw new NotFoundException('Không tìm thấy thông báo quản trị');
    }

    if (!notification.isRead) {
      notification.isRead = true;
      notification.readAt = new Date();
      notification.updateBy = adminId;
      return this.notificationRepo.save(notification);
    }

    return notification;
  }

  async markAllAsReadForAdmin(
    adminId: string,
  ): Promise<{ updatedCount: number }> {
    const now = new Date();
    const result = await this.notificationRepo
      .createQueryBuilder()
      .update()
      .set({
        isRead: true,
        readAt: now,
        updatedAt: now,
        updateBy: adminId,
      })
      .where(
        'target_role = :role AND is_read = false AND deleted_at IS NULL',
        { role: NotificationTargetRole.ADMIN },
      )
      .execute();

    return { updatedCount: result.affected || 0 };
  }

  async deleteForAdmin(id: string, adminId: string): Promise<void> {
    const now = new Date();
    const result = await this.notificationRepo
      .createQueryBuilder()
      .update()
      .set({
        deletedAt: now,
        updatedAt: now,
        deleteBy: adminId,
      })
      .where('id = :id AND target_role = :role AND deleted_at IS NULL', {
        id,
        role: NotificationTargetRole.ADMIN,
      })
      .execute();

    if (!result.affected) {
      throw new NotFoundException('Không tìm thấy thông báo quản trị');
    }
  }
}
