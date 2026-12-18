import { Controller, Get, Put, Body, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '@app/common/guards/jwt-auth.guard';
import { UsersService } from '@app/modules/users/users.service';
import { UpdateProfileDto } from '@app/modules/auth/dto/update-profile.dto';

@Controller('users')
@UseGuards(JwtAuthGuard)
export class PublicUsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  async getProfile(@Req() req: Request) {
    const userId = (req.user as any).id;
    return this.usersService.getProfile(userId);
  }

  @Put('profile')
  async updateProfile(@Req() req: Request, @Body() body: UpdateProfileDto) {
    const userId = (req.user as any).id;
    return this.usersService.updateProfile(userId, body);
  }
}