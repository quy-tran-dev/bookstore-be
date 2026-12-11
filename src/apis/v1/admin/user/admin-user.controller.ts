import {
  Controller,
  Get,
  Put,
  Body,
  Req,
  UseGuards,
  Param,
  Patch,
  Query,
  DefaultValuePipe,
  ParseIntPipe,
} from '@nestjs/common';
import type { Request } from 'express';
import { Roles } from '@app/common/decorators/roles.decorator';
import { Role } from '@app/common/enums/role.enum';
import { JwtAuthGuard } from '@app/common/guards/jwt-auth.guard';
import { RolesGuard } from '@app/common/guards/role.guard';
import { UsersService } from '@app/modules/users/users.service';

@Controller('admin/users')
@UseGuards(JwtAuthGuard)
@UseGuards(RolesGuard)
@Roles(Role.ADMIN)
export class AdminUsersController {
  constructor(private readonly usersService: UsersService) {}

  // ==========================================
  // API DÀNH RIÊNG CHO ADMIN
  // ==========================================
  @Get()
  async getAllUsers(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    // Dùng hàm từ BaseService (có chuẩn hóa page >= 1 và kẹp limit <= 1000)
    return this.usersService.findAllPaginated(page, limit, {
      order: { createdAt: 'DESC', id: 'ASC' } as any,
    });
  }

  @Patch(':id/block')
  async blockUser(@Param('id') id: string, @Req() req: Request) {
    const adminId = (req.user as any).id;
    await this.usersService.blockUser(id as string, adminId as string);
    return { message: 'Đã khóa tài khoản người dùng' };
  }

  @Patch(':id/unblock')
  async unblockUser(@Param('id') id: string, @Req() req: Request) {
    const adminId = (req.user as any).id;
    await this.usersService.unblockUser(id as string, adminId as string);
    return { message: 'Đã mở khóa tài khoản người dùng' };
  }
}
