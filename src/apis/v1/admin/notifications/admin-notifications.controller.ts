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
import { RolesGuard } from '@app/common/guards/role.guard';
import { Roles } from '@app/common/decorators/roles.decorator';
import { Role } from '@app/common/enums/role.enum';
import { NotificationsService } from '@app/modules/notifications/notifications.service';
import { QueryNotificationDto } from '@app/modules/notifications/dto/query-notification.dto';

@Controller('admin/notifications')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
export class AdminNotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get()
  findAll(@Query() query: QueryNotificationDto) {
    return this.notificationsService.getAdminNotifications(query);
  }

  @Get('unread-count')
  getUnreadCount() {
    return this.notificationsService.getAdminUnreadCount();
  }

  @Patch('read-all')
  async markAllAsRead(@Req() req: any) {
    const result = await this.notificationsService.markAllAsReadForAdmin(
      req.user?.id,
    );
    return {
      message: 'Đã đánh dấu tất cả thông báo quản trị là đã đọc',
      data: result,
    };
  }

  @Patch(':id/read')
  markAsRead(@Param('id') id: string, @Req() req: any) {
    return this.notificationsService.markAsReadForAdmin(id, req.user?.id);
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @Req() req: any) {
    await this.notificationsService.deleteForAdmin(id, req.user?.id);
    return { message: 'Đã xóa thông báo quản trị' };
  }
}
