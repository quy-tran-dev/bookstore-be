import { NotificationType } from '@app/common/enums/notification-type.enum';

export interface NotificationLegacyEvent {
  event: string;
  payload: Record<string, any>;
}

export interface CreateUserNotificationPayload {
  recipientId: string;
  type: NotificationType;
  title: string;
  message: string;
  metadata?: Record<string, any> | null;
  actorId?: string;
  legacyEvent?: NotificationLegacyEvent;
}

export interface CreateAdminNotificationPayload {
  type: NotificationType;
  title: string;
  message: string;
  metadata?: Record<string, any> | null;
  actorId?: string;
  legacyEvent?: NotificationLegacyEvent;
}
