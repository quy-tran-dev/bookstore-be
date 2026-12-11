jest.mock('uuid', () => ({
  v7: () => '019a0000-0000-7000-8000-000000000001',
}));

import { NotFoundException } from '@nestjs/common';
import { of, lastValueFrom } from 'rxjs';
import { BaseEntity } from './base.entity';
import { BaseService } from './base.service';
import { TransformResponseInterceptor } from '../interceptors/transform.interceptor';

class DummyEntity extends BaseEntity {
  name!: string;
}

describe('BaseService - Kiểm thử phân trang (Pagination Bounds) & Audit Trail (createBy/updateBy/deleteBy)', () => {
  let service: BaseService<DummyEntity>;
  let mockQb: any;
  let mockRepo: any;

  beforeEach(() => {
    mockQb = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn(),
    };

    mockRepo = {
      create: jest.fn((payload) => ({ ...payload })),
      save: jest.fn(async (entity) => entity),
      findOne: jest.fn(),
      findAndCount: jest.fn(async () => [[], 0]),
      update: jest.fn(async () => ({ affected: 1 })),
      restore: jest.fn(async () => ({ affected: 1 })),
      createQueryBuilder: jest.fn(() => mockQb),
    };

    service = new BaseService<DummyEntity>(mockRepo);
  });

  it('findAllPaginated phải chuẩn hóa page <= 0 về 1 và kẹp trần limit tối đa 1000', async () => {
    mockRepo.findAndCount.mockResolvedValueOnce([[{ id: '1' }], 2500]);

    const res = await service.findAllPaginated(-3, 99999);

    expect(mockRepo.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 0,
        take: 1000,
      }),
    );
    expect(res.pagination).toEqual({
      total: 2500,
      page: 1,
      limit: 1000,
      totalPages: 3,
    });
  });

  it('create phải gán createBy mà không mutate object đầu vào', async () => {
    const input: Partial<DummyEntity> = { name: 'Test Book' };
    const saved = await service.create(input, 'admin-1');

    expect(saved.createBy).toBe('admin-1');
    expect(input.createBy).toBeUndefined();
  });

  it('update phải gán updateBy và không cho ghi đè các field hệ thống (id, createBy, deleteBy)', async () => {
    mockRepo.findOne.mockResolvedValueOnce({
      id: 'entity-1',
      name: 'Old Name',
      createBy: 'creator-1',
      deleteBy: null,
    });

    const updated = await service.update(
      'entity-1',
      {
        id: 'hacked-id',
        name: 'New Name',
        createBy: 'hacker',
        deleteBy: 'hacker',
      } as any,
      'editor-2',
    );

    expect(updated.id).toBe('entity-1');
    expect(updated.name).toBe('New Name');
    expect(updated.createBy).toBe('creator-1');
    expect(updated.updateBy).toBe('editor-2');
    expect(updated.deleteBy).toBeNull();
  });

  it('softDelete phải chạy atomic 1 câu SQL cập nhật đồng thời deletedAt, updatedAt, deleteBy và báo lỗi nếu không có dòng nào bị ảnh hưởng', async () => {
    mockQb.execute.mockResolvedValueOnce({ affected: 1 });

    await service.softDelete('entity-1', 'admin-del');

    expect(mockQb.update).toHaveBeenCalled();
    expect(mockQb.set).toHaveBeenCalledWith(
      expect.objectContaining({
        deleteBy: 'admin-del',
        deletedAt: expect.any(Date),
        updatedAt: expect.any(Date),
      }),
    );
    expect(mockQb.where).toHaveBeenCalledWith(
      'id = :id AND deleted_at IS NULL',
      { id: 'entity-1' },
    );

    mockQb.execute.mockResolvedValueOnce({ affected: 0 });
    await expect(service.softDelete('missing-id', 'admin-del')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('restore phải gọi repo.restore TRƯỚC rồi mới cập nhật updateBy và reset deleteBy về null', async () => {
    const callOrder: string[] = [];
    mockRepo.restore.mockImplementationOnce(async () => {
      callOrder.push('restore');
      return { affected: 1 };
    });
    mockRepo.update.mockImplementationOnce(async () => {
      callOrder.push('update');
      return { affected: 1 };
    });

    await service.restore('entity-1', 'admin-restore');

    expect(callOrder).toEqual(['restore', 'update']);
    expect(mockRepo.restore).toHaveBeenCalledWith('entity-1');
    expect(mockRepo.update).toHaveBeenCalledWith('entity-1', {
      deleteBy: null,
      updateBy: 'admin-restore',
    });
  });

  it('TransformResponseInterceptor phải giữ nguyên field stats cùng với data và pagination', async () => {
    const interceptor = new TransformResponseInterceptor();
    const mockContext: any = {
      switchToHttp: () => ({
        getResponse: () => ({ statusCode: 200 }),
      }),
    };
    const mockNext: any = {
      handle: () =>
        of({
          data: [{ id: 'rev-1', rating: 5 }],
          stats: { averageRating: 4.8, totalReviews: 12 },
          pagination: { total: 12, page: 1, limit: 10, totalPages: 2 },
        }),
    };

    const result = await lastValueFrom(
      interceptor.intercept(mockContext, mockNext),
    );

    expect(result.statusCode).toBe(200);
    expect(result.data).toEqual([{ id: 'rev-1', rating: 5 }]);
    expect(result.stats).toEqual({ averageRating: 4.8, totalReviews: 12 });
    expect(result.pagination).toEqual({
      total: 12,
      page: 1,
      limit: 10,
      totalPages: 2,
    });
  });
});
