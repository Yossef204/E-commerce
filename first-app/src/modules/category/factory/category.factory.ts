import { BadRequestException, Injectable } from '@nestjs/common';
import { CreateCategoryDto } from '../dto/create-category.dto';
import { Category } from '../entities/category.entity';
import slugify from 'slugify';

@Injectable()
export class CategoryFactory {
  createCategory(createCategoryDto: CreateCategoryDto): Category {
    if (!createCategoryDto || typeof createCategoryDto.name !== 'string') {
      throw new BadRequestException('Category name is required and must be a string');
    }

    const trimmedName = createCategoryDto.name.trim();
    if (!trimmedName || trimmedName.length < 2) {
      throw new BadRequestException('Category name cannot be empty and must be at least 2 characters long');
    }

    // Generate slug using existing project convention (strict lowercase slugify)
    const generatedSlug = slugify(trimmedName, { lower: true, strict: true, trim: true });

    if (!generatedSlug || !generatedSlug.trim()) {
      throw new BadRequestException('Invalid category name: unable to generate a valid slug');
    }

    const newCategory = new Category();
    newCategory.name = trimmedName;
    newCategory.slug = generatedSlug;
    newCategory.description = createCategoryDto.description;
    newCategory.image = createCategoryDto.image;
    newCategory.folderId = createCategoryDto.folderId;
    return newCategory;
  }

  updateCategory() {}
}
