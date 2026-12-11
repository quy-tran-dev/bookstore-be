import {
  Repository,
  ObjectLiteral,
  FindOptionsWhere,
  DeepPartial,
  Not,
  FindManyOptions,
} from 'typeorm';
import { NotFoundException } from '@nestjs/common';
import { PaginationResult } from '../interfaces/pagination.interface';
import { BaseEntity } from './base.entity';

export class BaseService<T extends BaseEntity> {
  protected static readonly MAX_PAGINATION_LIMIT = 1000;

  constructor(protected readonly repo: Repository<T>) {}

  async create(data: Partial<T>, currentUserId?: string): Promise<T> {
    const payload: Partial<T> = { ...data };
    if (currentUserId) {
      (payload as any).createBy = currentUserId;
    }
    const entity = this.repo.create(payload as DeepPartial<T>);
    return this.repo.save(entity);
  }

  async createMany(
    datas: DeepPartial<T>[],
    currentUserId?: string,
  ): Promise<T[]> {
    const entities: T[] = [];

    for (const data of datas) {
      const payload: DeepPartial<T> = { ...data };
      if (currentUserId) {
        (payload as any).createBy = currentUserId;
      }
      const entity = this.repo.create(payload);
      const result = await this.repo.save(entity);
      entities.push(result);
    }
    return entities;
  }

  async findAllPaginated(
    page: number = 1,
    limit: number = 10,
    options?: FindManyOptions<T>, // Cho phép truyền các điều kiện lọc, sắp xếp, v.v.
  ): Promise<PaginationResult<T>> {
    // Chuẩn hóa page >= 1 và kẹp limit trong khoảng [1, MAX_PAGINATION_LIMIT] để tránh quá tải DB
    page = Math.max(1, page || 1);
    limit = Math.min(BaseService.MAX_PAGINATION_LIMIT, Math.max(1, limit || 10));

    const skip = (page - 1) * limit;

    // Sử dụng findAndCount để lấy cả dữ liệu và tổng số bản ghi
    const [data, total] = await this.repo.findAndCount({
      ...options, // Kế thừa các tùy chọn lọc, sắp xếp, v.v. từ tham số options
      skip,
      take: limit,
    });

    const totalPages = Math.ceil(total / limit);

    return {
      data,
      pagination: {
        total,
        page,
        limit,
        totalPages,
      },
    };
  }

  async findAll(): Promise<T[]> {
    return await this.repo.find();
  }

  // Lấy các bản ghi đã bị xoá mềm
  async findSoftDeleted(): Promise<T[]> {
    return this.repo
      .createQueryBuilder()
      .withDeleted()
      .where('deleted_at IS NOT NULL')
      .getMany();
  }

  async findPaginatedSoftDeleted(
    page: number = 1,
    limit: number = 10,
    options?: FindManyOptions<T>, // Cho phép truyền các điều kiện lọc, sắp xếp, v.v.
  ): Promise<PaginationResult<T>> {
    // Chuẩn hóa page >= 1 và kẹp limit trong khoảng [1, MAX_PAGINATION_LIMIT]
    page = Math.max(1, page || 1);
    limit = Math.min(BaseService.MAX_PAGINATION_LIMIT, Math.max(1, limit || 10));

    const skip = (page - 1) * limit;

    // Sử dụng findAndCount để lấy cả dữ liệu và tổng số bản ghi
    const [data, total] = await this.repo.findAndCount({
      ...options, // Kế thừa các tùy chọn lọc, sắp xếp, v.v. từ tham số options
      skip,
      take: limit,
      withDeleted: true,
    });

    const totalPages = Math.ceil(total / limit);

    return {
      data,
      pagination: {
        total,
        page,
        limit,
        totalPages,
      },
    };
  }

  async findOne(where: FindOptionsWhere<T>): Promise<T> {
    const entity = await this.repo.findOne({ where });
    if (!entity) {
      throw new NotFoundException('Entity not found');
    }
    return entity;
  }

  async update(
    id: string,
    data: Partial<T>,
    currentUserId?: string,
  ): Promise<T> {
    const entity = await this.findOne({ id } as FindOptionsWhere<T>);
    // Tạo bản sao và loại bỏ các trường hệ thống tránh bị ghi đè ngoài ý muốn
    const {
      id: _id,
      createdAt: _createdAt,
      createBy: _createBy,
      deletedAt: _deletedAt,
      deleteBy: _deleteBy,
      ...safeData
    } = (data || {}) as any;

    if (currentUserId) {
      safeData.updateBy = currentUserId;
    }
    Object.assign(entity, safeData);
    return await this.repo.save(entity);
  }

  async softDelete(id: string, currentUserId?: string): Promise<void> {
    const now = new Date();
    const result = await this.repo
      .createQueryBuilder()
      .update()
      .set({
        deletedAt: now,
        updatedAt: now,
        ...(currentUserId ? { deleteBy: currentUserId } : {}),
      } as any)
      .where('id = :id AND deleted_at IS NULL', { id })
      .execute();

    if (!result.affected) {
      throw new NotFoundException('Entity not found or already deleted');
    }
  }

  async restore(id: string, currentUserId?: string): Promise<void> {
    // Khôi phục bản ghi trước để gỡ deleted_at IS NOT NULL, sau đó mới cập nhật updateBy và xóa deleteBy cũ
    const result = await this.repo.restore(id);
    if (result.affected === 0) {
      throw new NotFoundException('Entity not found or not deleted');
    }

    const updatePayload: Record<string, any> = {
      deleteBy: null,
    };
    if (currentUserId) {
      updatePayload.updateBy = currentUserId;
    }
    await this.repo.update(id as any, updatePayload as any);
  }

  async findWithDeleted(id: string): Promise<T> {
    const entity = await this.repo.findOne({
      where: { id } as FindOptionsWhere<T>,
      withDeleted: true,
    });
    if (!entity) {
      throw new NotFoundException('Entity not found (even soft-deleted)');
    }
    return entity;
  }
}
