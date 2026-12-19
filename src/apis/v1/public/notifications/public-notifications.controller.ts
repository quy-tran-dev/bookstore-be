import {
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '@app/common/guards/jwt-auth.guard';
import { NotificationsService } from '@app/modules/notifications/notifications.service';
import { QueryNotificationDto } from '@app/modules/notifications/dto/query-notification.dto';

@Controller('notifications')
@UseGuards(JwtAuthGuard)
export class PublicNotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get()
  findMyNotifications(@Req() req: any, @Query() query: QueryNotificationDto) {
    return this.notificationsService.getUserNotifications(req.user?.id, query);
  }

  @Get('unread-count')
  getUnreadCount(@Req() req: any) {
    return this.notificationsService.getUserUnreadCount(req.user?.id);
  }

  @Patch('read-all')
  async markAllAsRead(@Req() req: any) {
    const result = await this.notificationsService.markAllAsReadForUser(
      req.user?.id,
    );
    return {
      message: 'Đã đánh dấu tất cả thông báo là đã đọc',
      data: result,
    };
  }

  @Patch(':id/read')
  markAsRead(@Param('id') id: string, @Req() req: any) {
    return this.notificationsService.markAsReadForUser(id, req.user?.id);
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @Req() req: any) {
    await this.notificationsService.deleteForUser(id, req.user?.id);
    return { message: 'Đã xóa thông báo' };
  }
}
