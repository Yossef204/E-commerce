import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { UpdateCategoryDto } from './dto/update-category.dto';
import { Category } from './entities/category.entity';
import { CategoryRepo } from '../../models/category/category.repository';
import slugify from 'slugify';

@Injectable()
export class CategoryService {
  private readonly logger = new Logger(CategoryService.name);

  constructor(private readonly categoryRepo: CategoryRepo) {}

  async create(category: Category) {
    if (!category || !category.name || typeof category.name !== 'string' || !category.name.trim()) {
      throw new BadRequestException('Category name is required and must be a non-empty string');
    }

    const trimmedName = category.name.trim();
    if (trimmedName.length < 2) {
      throw new BadRequestException('Category name must be at least 2 characters long');
    }

    let slug = category.slug;
    if (!slug || typeof slug !== 'string' || !slug.trim()) {
      slug = slugify(trimmedName, { lower: true, strict: true, trim: true });
    }

    if (!slug || !slug.trim()) {
      throw new BadRequestException('Invalid category name: unable to generate a valid slug');
    }

    category.name = trimmedName;
    category.slug = slug;

    // 1. Check category existence by name
    const categoryExist = await this.categoryRepo.getOne({
      name: category.name,
    });

    if (categoryExist) {
      throw new ConflictException('Category Already Exists');
    }

    // 2. Check category existence by slug
    const slugExist = await this.categoryRepo.getOne({
      slug: category.slug,
    });

    if (slugExist) {
      throw new ConflictException('Category Already Exists');
    }

    try {
      return await this.categoryRepo.create(category);
    } catch (error: any) {
      this.logger.warn(`[CategoryService.create] Database operation failed: ${error.message}`);
      if (
        error?.code === 11000 ||
        (error?.name === 'MongoServerError' && error?.message?.includes('E11000'))
      ) {
        throw new ConflictException('Category Already Exists');
      }
      if (error?.name === 'ValidationError') {
        throw new BadRequestException(error.message || 'Category validation failed');
      }
      throw error;
    }
  }

  async findAll() {
    return await this.categoryRepo.getAll({});
  }

  async findOne(id: string) {
    if (!id) {
      throw new BadRequestException('Invalid category ID format');
    }

    const category = await this.categoryRepo.getOne({ _id: id as any });
    if (!category) {
      throw new NotFoundException(`Category with ID ${id} not found`);
    }
    return category;
  }

  async update(id: string, updateCategoryDto: UpdateCategoryDto) {
    if (!id) {
      throw new BadRequestException('Invalid category ID format');
    }

    const updateData: any = {};
    if (updateCategoryDto.name !== undefined) {
      if (typeof updateCategoryDto.name !== 'string') {
        throw new BadRequestException('Category name must be a string');
      }
      const trimmedName = updateCategoryDto.name.trim();
      if (!trimmedName || trimmedName.length < 2) {
        throw new BadRequestException('Category name cannot be empty and must be at least 2 characters long');
      }
      const slugVal = slugify(trimmedName, { lower: true, strict: true, trim: true });
      if (!slugVal || !slugVal.trim()) {
        throw new BadRequestException('Invalid category name: unable to generate a valid slug');
      }
      updateData.name = trimmedName;
      updateData.slug = slugVal;

      // Check collision with other categories by name or slug
      const existingName = await this.categoryRepo.getOne({
        _id: { $ne: id as any },
        name: trimmedName,
      });
      if (existingName) {
        throw new ConflictException('Category Already Exists');
      }

      const existingSlug = await this.categoryRepo.getOne({
        _id: { $ne: id as any },
        slug: slugVal,
      });
      if (existingSlug) {
        throw new ConflictException('Category Already Exists');
      }
    }

    if (updateCategoryDto.description !== undefined) {
      updateData.description = updateCategoryDto.description;
    }
    if (updateCategoryDto.image !== undefined) {
      updateData.image = updateCategoryDto.image;
    }
    if (updateCategoryDto.folderId !== undefined) {
      updateData.folderId = updateCategoryDto.folderId;
    }

    try {
      const updated = await this.categoryRepo.updateOne(
        { _id: id as any },
        updateData,
      );
      if (!updated) {
        throw new NotFoundException(`Category with ID ${id} not found`);
      }
      return updated;
    } catch (error: any) {
      this.logger.warn(`[CategoryService.update] Database operation failed: ${error.message}`);
      if (
        error?.code === 11000 ||
        (error?.name === 'MongoServerError' && error?.message?.includes('E11000'))
      ) {
        throw new ConflictException('Category Already Exists');
      }
      if (error?.name === 'ValidationError') {
        throw new BadRequestException(error.message || 'Category validation failed');
      }
      throw error;
    }
  }

  async remove(id: string) {
    if (!id) {
      throw new BadRequestException('Invalid category ID format');
    }

    const deleted = await this.categoryRepo.deleteOne({ _id: id as any });
    if (!deleted) {
      throw new NotFoundException(`Category with ID ${id} not found`);
    }
    return { success: true, message: 'Category removed successfully', data: deleted };
  }
}
