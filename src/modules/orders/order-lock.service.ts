import {
  Injectable,
  ConflictException,
  Logger,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import Redis from 'ioredis';

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

// Lua Script trừ kho Atomic trên Redis:
// Nếu key chưa tồn tại -> nạp snapshot từ DB (ARGV[2]) rồi kiểm tra >= qty (ARGV[1]) mới DECRBY.
// Trả về tồn kho còn lại (>= 0) nếu thành công, hoặc -1 nếu không đủ hàng.
const DEDUCT_STOCK_LUA = `
local current = redis.call("get", KEYS[1])
if not current then
  redis.call("set", KEYS[1], ARGV[2], "EX", ARGV[3])
  current = ARGV[2]
end
local stock = tonumber(current)
local qty = tonumber(ARGV[1])
if stock < qty then
  return -1
end
local remaining = redis.call("decrby", KEYS[1], qty)
redis.call("expire", KEYS[1], ARGV[3])
return remaining
`;

// Lua Script hoàn kho Atomic trên Redis khi Rollback Transaction hoặc khi Hủy/Hoàn tiền đơn hàng
const RESTORE_STOCK_LUA = `
if redis.call("exists", KEYS[1]) == 1 then
  local updated = redis.call("incrby", KEYS[1], tonumber(ARGV[1]))
  redis.call("expire", KEYS[1], ARGV[2])
  return updated
end
return -1
`;

/**
 * DISTRIBUTED LOCK SERVICE (REDIS SET NX PX + LUA UNLOCK, FALLBACK IN-MEMORY)
 * ---------------------------------------------------------------------------
 * Chống Race Condition mức ứng dụng:
 * 1. Chặn Double-Click / Concurrent Checkout từ cùng một khách hàng.
 * 2. Chặn hủy đơn / hoàn tiền đồng thời (Double-Refund) trên cùng một mã đơn hàng.
 * Khi Redis không sẵn sàng (ví dụ chạy Unit Test hoặc dev offline), tự động chuyển sang
 * cơ chế khóa bộ nhớ cục bộ (In-Memory Lock) an toàn mà không làm gián đoạn hệ thống.
 */
@Injectable()
export class OrderLockService implements OnModuleDestroy {
  private readonly logger = new Logger(OrderLockService.name);
  private redisClient: Redis | null = null;
  private redisAvailable = false;
  private readonly memoryLocks = new Map<
    string,
    { token: string; expiresAt: number }
  >();
  private readonly memoryStocks = new Map<
    string,
    { stock: number; expiresAt: number }
  >();

  constructor(private readonly configService?: ConfigService) {
    const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.JEST_WORKER_ID);
    if (!isTestEnv && this.configService) {
      this.initRedisClient();
    }
  }

  private initRedisClient() {
    try {
      const host = this.configService?.get<string>('REDIS_HOST') || 'localhost';
      const port = Number(this.configService?.get<number>('REDIS_PORT') || 6379);
      const password = this.configService?.get<string>('REDIS_PASSWORD');
      const db = Number(this.configService?.get<number>('REDIS_DB') || 0);

      this.redisClient = new Redis({
        host,
        port,
        db,
        ...(password ? { password } : {}),
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 1000,
        retryStrategy: () => null, // Không treo request nếu Redis đang tắt
      });

      this.redisClient.on('ready', () => {
        this.redisAvailable = true;
      });
      this.redisClient.on('error', () => {
        this.redisAvailable = false;
      });
      this.redisClient.on('close', () => {
        this.redisAvailable = false;
      });
    } catch {
      this.redisAvailable = false;
      this.redisClient = null;
    }
  }

  async onModuleDestroy() {
    if (this.redisClient) {
      try {
        await this.redisClient.quit();
      } catch {
        this.redisClient.disconnect();
      }
    }
  }

  async acquireLock(
    key: string,
    ttlMs: number = 5000,
  ): Promise<string | null> {
    const token = crypto.randomBytes(16).toString('hex');

    if (this.redisClient) {
      try {
        if (!this.redisAvailable && this.redisClient.status === 'wait') {
          await this.redisClient.connect();
        }
        if (this.redisClient.status === 'ready') {
          const ok = await this.redisClient.set(key, token, 'PX', ttlMs, 'NX');
          return ok === 'OK' ? token : null;
        }
      } catch (err: any) {
        this.redisAvailable = false;
        this.logger.warn(
          `Redis lock fallback sang In-Memory cho key [${key}]: ${err?.message || err}`,
        );
      }
    }

    // Fallback In-Memory Lock (có hết hạn TTL)
    const now = Date.now();
    const existing = this.memoryLocks.get(key);
    if (existing && existing.expiresAt > now) {
      return null;
    }

    this.memoryLocks.set(key, { token, expiresAt: now + ttlMs });
    return token;
  }

  async releaseLock(key: string, token: string): Promise<void> {
    if (this.redisClient && this.redisClient.status === 'ready') {
      try {
        await this.redisClient.eval(RELEASE_LOCK_LUA, 1, key, token);
        return;
      } catch {
        // Fallback dọn memory lock nếu Redis ngắt giữa chừng
      }
    }

    const existing = this.memoryLocks.get(key);
    if (existing && existing.token === token) {
      this.memoryLocks.delete(key);
    }
  }

  /**
   * Bọc một tác vụ quan trọng trong Distributed Lock.
   * Nếu lock đang bị giữ bởi một request song song khác -> ném ConflictException (409).
   */
  async withLock<T>(
    key: string,
    ttlMs: number,
    conflictMessage: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const token = await this.acquireLock(key, ttlMs);
    if (!token) {
      throw new ConflictException(conflictMessage);
    }

    try {
      return await task();
    } finally {
      await this.releaseLock(key, token);
    }
  }

  /**
   * Trừ kho Atomic bằng Lua Script trên Redis (kèm fallback In-Memory nếu Redis offline).
   * - Nếu Redis có sẵn: chạy nguyên tử DEDUCT_STOCK_LUA (không thể bị race condition giữa 2 request).
   * - Trả về { ok: true, remaining } nếu giữ kho thành công; { ok: false, remaining: -1 } nếu hết hàng.
   */
  async reserveStockAtomic(
    productId: string,
    qty: number,
    dbStockSnapshot: number,
    ttlSeconds: number = 60,
  ): Promise<{ ok: boolean; remaining: number }> {
    const key = `product:stock:${productId}`;

    if (this.redisClient) {
      try {
        if (!this.redisAvailable && this.redisClient.status === 'wait') {
          await this.redisClient.connect();
        }
        if (this.redisClient.status === 'ready') {
          const remaining = Number(
            await this.redisClient.eval(
              DEDUCT_STOCK_LUA,
              1,
              key,
              String(qty),
              String(dbStockSnapshot),
              String(ttlSeconds),
            ),
          );
          return { ok: remaining >= 0, remaining };
        }
      } catch (err: any) {
        this.redisAvailable = false;
        this.logger.warn(
          `Redis Lua reserveStock fallback sang In-Memory cho [${productId}]: ${err?.message || err}`,
        );
      }
    }

    // Fallback In-Memory Atomic
    const now = Date.now();
    const cached = this.memoryStocks.get(key);
    const currentStock =
      cached && cached.expiresAt > now ? cached.stock : dbStockSnapshot;
    if (currentStock < qty) {
      return { ok: false, remaining: -1 };
    }
    const remaining = currentStock - qty;
    this.memoryStocks.set(key, {
      stock: remaining,
      expiresAt: now + ttlSeconds * 1000,
    });
    return { ok: true, remaining };
  }

  /**
   * Hoàn kho Atomic bằng Lua Script trên Redis (khi Rollback giao dịch lỗi hoặc khi Hủy/Refund đơn).
   */
  async restoreStockAtomic(
    productId: string,
    qty: number,
    ttlSeconds: number = 60,
  ): Promise<void> {
    const key = `product:stock:${productId}`;

    if (this.redisClient && this.redisClient.status === 'ready') {
      try {
        await this.redisClient.eval(
          RESTORE_STOCK_LUA,
          1,
          key,
          String(qty),
          String(ttlSeconds),
        );
        return;
      } catch {
        // Fallback sang in-memory
      }
    }

    const now = Date.now();
    const cached = this.memoryStocks.get(key);
    if (cached && cached.expiresAt > now) {
      this.memoryStocks.set(key, {
        stock: cached.stock + qty,
        expiresAt: now + ttlSeconds * 1000,
      });
    }
  }
}
