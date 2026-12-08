import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OrdersService } from './orders.service';
import { OrderLockService } from './order-lock.service';
import { Order } from './entities/order.entity';
import { OrderItem } from './entities/order-item.entity';
import { AdminOrdersController } from '@app/apis/v1/admin/orders/admin-orders.controller';
import { PuclicOrdersController } from '@app/apis/v1/public/orders/public-orders.controller';
import { MailModule } from '../mail/mail.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PaymentModule } from '../payment/payment.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Order, OrderItem]),
    NotificationsModule,
    MailModule,
    PaymentModule,
  ],
  controllers: [AdminOrdersController, PuclicOrdersController],
  providers: [OrdersService],
  exports: [OrdersService, TypeOrmModule],
})
export class OrdersModule {}