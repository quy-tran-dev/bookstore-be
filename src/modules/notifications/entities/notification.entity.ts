import { Entity, Column, ManyToOne, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '@app/common/base/base.entity';
import { User } from '@app/modules/users/entities/user.entity';
import {
  NotificationTargetRole,
  NotificationType,
} from '@app/common/enums/notification-type.enum';

@Entity('notifications')
@Index('IDX_notifications_recipient_read_created', [
  'recipientId',
  'isRead',
  'createdAt',
])
@Index('IDX_notifications_role_read_created', [
  'targetRole',
  'isRead',
  'createdAt',
])
export class Notification extends BaseEntity {
  @Column({ name: 'recipient_id', type: 'uuid', nullable: true })
  recipientId?: string | null;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: true })
  @JoinColumn({ name: 'recipient_id' })
  recipient?: User | null;

  @Column({
    name: 'target_role',
    type: 'varchar',
    length: 20,
    default: NotificationTargetRole.CUSTOMER,
  })
  targetRole!: NotificationTargetRole;

  @Column({
    name: 'type',
    type: 'varchar',
    length: 50,
    default: NotificationType.SYSTEM,
  })
  type!: NotificationType;

  @Column({ type: 'varchar', length: 255 })
  title!: string;

  @Column({ type: 'text' })
  message!: string;

  @Column({ type: 'jsonb', nullable: true })
  metadata?: Record<string, any> | null;

  @Column({ name: 'is_read', type: 'boolean', default: false })
  isRead!: boolean;

  @Column({ name: 'read_at', type: 'timestamptz', nullable: true })
  readAt?: Date | null;
}
