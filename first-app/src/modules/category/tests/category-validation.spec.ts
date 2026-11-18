import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as supertest from 'supertest';
const request = (supertest as any).default || supertest;
import { Types } from 'mongoose';
import mongoose from 'mongoose';
import { CategoryController } from '../category.controller';
import { CategoryService } from '../category.service';
import { CategoryFactory } from '../factory/category.factory';
import { CategoryRepo } from '../../../models/category/category.repository';
import { AuthenticationGuard } from '../../../common/guards/authentication.guard';
import { MongooseExceptionFilter } from '../../../common/filters/mongoose-exception.filter';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Reflector } from '@nestjs/core';

describe('Category Module — DTO Validation & Mongoose Error Handling Suite', () => {
  let app: INestApplication;
  let mockCategoryRepo: {
    create: jest.Mock;
    getOne: jest.Mock;
    getAll: jest.Mock;
    updateOne: jest.Mock;
    deleteOne: jest.Mock;
  };

  beforeAll(async () => {
    mockCategoryRepo = {
      create: jest.fn(),
      getOne: jest.fn(),
      getAll: jest.fn(),
      updateOne: jest.fn(),
      deleteOne: jest.fn(),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [CategoryController],
      providers: [
        CategoryService,
        CategoryFactory,
        {
          provide: CategoryRepo,
          useValue: mockCategoryRepo,
        },
        { provide: JwtService, useValue: {} },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        { provide: CACHE_MANAGER, useValue: { get: jest.fn(), set: jest.fn() } },
        { provide: Reflector, useValue: new Reflector() },
      ],
    })
      .overrideGuard(AuthenticationGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();

    // Mirror main.ts global pipe and exception filter configuration
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(new MongooseExceptionFilter());

    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  // 1. Valid English Category
  it('1. Valid English category creates successfully with trimmed name and slug', async () => {
    mockCategoryRepo.getOne.mockResolvedValue(null);
    mockCategoryRepo.create.mockImplementation(async (cat) => ({
      _id: new Types.ObjectId(),
      ...cat,
    }));

    const res = await request(app.getHttpServer())
      .post('/category')
      .send({
        name: '  Electronics and Gadgets  ',
        description: 'High-end consumer tech',
      })
      .expect(201);

    expect(res.body.success).toBe(true);
    expect(res.body.data.name).toBe('Electronics and Gadgets');
    expect(res.body.data.slug).toBe('electronics-and-gadgets');
    expect(mockCategoryRepo.create).toHaveBeenCalledTimes(1);
    expect(mockCategoryRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Electronics and Gadgets',
        slug: 'electronics-and-gadgets',
      }),
    );
  });

  // 2. Valid Arabic Category
  it('2. Valid Arabic category creates successfully with transliterated slug', async () => {
    mockCategoryRepo.getOne.mockResolvedValue(null);
    mockCategoryRepo.create.mockImplementation(async (cat) => ({
      _id: new Types.ObjectId(),
      ...cat,
    }));

    const res = await request(app.getHttpServer())
      .post('/category')
      .send({
        name: '  ملابس رجالية  ',
        description: 'أحدث صيحات الموضة',
      })
      .expect(201);

    expect(res.body.success).toBe(true);
    expect(res.body.data.name).toBe('ملابس رجالية');
    expect(res.body.data.slug).toBe('mlabs-rjalyh');
    expect(mockCategoryRepo.create).toHaveBeenCalledTimes(1);
  });

  // 3. Missing Name
  it('3. Missing name is rejected by ValidationPipe (HTTP 400, repo.create not called)', async () => {
    const res = await request(app.getHttpServer())
      .post('/category')
      .send({
        description: 'Category without name',
      })
      .expect(400);

    expect(res.body.statusCode).toBe(400);
    expect(mockCategoryRepo.create).not.toHaveBeenCalled();
  });

  // 4. Empty Name
  it('4. Empty name is rejected by ValidationPipe (HTTP 400, repo.create not called)', async () => {
    const res = await request(app.getHttpServer())
      .post('/category')
      .send({
        name: '',
      })
      .expect(400);

    expect(res.body.statusCode).toBe(400);
    expect(mockCategoryRepo.create).not.toHaveBeenCalled();
  });

  // 5. Whitespace-Only Name
  it('5. Whitespace-only name is trimmed and rejected by ValidationPipe (HTTP 400, repo.create not called)', async () => {
    const res = await request(app.getHttpServer())
      .post('/category')
      .send({
        name: '     ',
      })
      .expect(400);

    expect(res.body.statusCode).toBe(400);
    expect(mockCategoryRepo.create).not.toHaveBeenCalled();
  });

  // 6. Null Name
  it('6. Null name is rejected by ValidationPipe (HTTP 400, repo.create not called)', async () => {
    const res = await request(app.getHttpServer())
      .post('/category')
      .send({
        name: null,
      })
      .expect(400);

    expect(res.body.statusCode).toBe(400);
    expect(mockCategoryRepo.create).not.toHaveBeenCalled();
  });

  // 7. Numeric Name
  it('7. Numeric name is rejected by ValidationPipe (HTTP 400, repo.create not called)', async () => {
    const res = await request(app.getHttpServer())
      .post('/category')
      .send({
        name: 12345,
      })
      .expect(400);

    expect(res.body.statusCode).toBe(400);
    expect(mockCategoryRepo.create).not.toHaveBeenCalled();
  });

  // 8. Boolean Name
  it('8. Boolean name is rejected by ValidationPipe (HTTP 400, repo.create not called)', async () => {
    const res = await request(app.getHttpServer())
      .post('/category')
      .send({
        name: true,
      })
      .expect(400);

    expect(res.body.statusCode).toBe(400);
    expect(mockCategoryRepo.create).not.toHaveBeenCalled();
  });

  // 9. Array Name
  it('9. Array name is rejected by ValidationPipe (HTTP 400, repo.create not called)', async () => {
    const res = await request(app.getHttpServer())
      .post('/category')
      .send({
        name: ['Electronics', 'Gadgets'],
      })
      .expect(400);

    expect(res.body.statusCode).toBe(400);
    expect(mockCategoryRepo.create).not.toHaveBeenCalled();
  });

  // 10. Object Name
  it('10. Object name is rejected by ValidationPipe (HTTP 400, repo.create not called)', async () => {
    const res = await request(app.getHttpServer())
      .post('/category')
      .send({
        name: { title: 'Electronics' },
      })
      .expect(400);

    expect(res.body.statusCode).toBe(400);
    expect(mockCategoryRepo.create).not.toHaveBeenCalled();
  });

  // 11. Missing Optional Description
  it('11. Missing optional description is allowed and creates category (HTTP 201)', async () => {
    mockCategoryRepo.getOne.mockResolvedValue(null);
    mockCategoryRepo.create.mockImplementation(async (cat) => ({
      _id: new Types.ObjectId(),
      ...cat,
    }));

    const res = await request(app.getHttpServer())
      .post('/category')
      .send({
        name: 'Books',
      })
      .expect(201);

    expect(res.body.success).toBe(true);
    expect(res.body.data.name).toBe('Books');
    expect(res.body.data.description).toBeUndefined();
    expect(mockCategoryRepo.create).toHaveBeenCalledTimes(1);
  });

  // 12. Invalid Description Type
  it('12. Invalid description type (number/array) is rejected by ValidationPipe (HTTP 400)', async () => {
    const res1 = await request(app.getHttpServer())
      .post('/category')
      .send({
        name: 'Books',
        description: 12345,
      })
      .expect(400);

    expect(res1.body.statusCode).toBe(400);

    const res2 = await request(app.getHttpServer())
      .post('/category')
      .send({
        name: 'Books',
        description: ['invalid', 'array'],
      })
      .expect(400);

    expect(res2.body.statusCode).toBe(400);
    expect(mockCategoryRepo.create).not.toHaveBeenCalled();
  });

  // 13. Empty Generated Slug
  it('13. Empty generated slug (special characters only) is rejected before CategoryRepo.create (HTTP 400)', async () => {
    const res = await request(app.getHttpServer())
      .post('/category')
      .send({
        name: '!??!?!',
      })
      .expect(400);

    expect(res.body.statusCode).toBe(400);
    expect(res.body.message).toContain('unable to generate a valid slug');
    expect(mockCategoryRepo.create).not.toHaveBeenCalled();
  });

  // 14. Duplicate Category Name
  it('14. Duplicate category name throws ConflictException (HTTP 409, repo.create not called)', async () => {
    mockCategoryRepo.getOne.mockImplementation(async (filter) => {
      if (filter.name === 'Electronics') {
        return { _id: new Types.ObjectId(), name: 'Electronics', slug: 'electronics' };
      }
      return null;
    });

    const res = await request(app.getHttpServer())
      .post('/category')
      .send({
        name: 'Electronics',
      })
      .expect(409);

    expect(res.body.statusCode).toBe(409);
    expect(res.body.message).toBe('Category Already Exists');
    expect(mockCategoryRepo.create).not.toHaveBeenCalled();
  });

  // 15. Duplicate Slug
  it('15. Duplicate slug throws ConflictException (HTTP 409, repo.create not called)', async () => {
    mockCategoryRepo.getOne.mockImplementation(async (filter) => {
      if (filter.slug === 'electronics') {
        return { _id: new Types.ObjectId(), name: 'Other Electronics', slug: 'electronics' };
      }
      return null;
    });

    const res = await request(app.getHttpServer())
      .post('/category')
      .send({
        name: 'Electronics!', // Generates slug "electronics"
      })
      .expect(409);

    expect(res.body.statusCode).toBe(409);
    expect(res.body.message).toBe('Category Already Exists');
    expect(mockCategoryRepo.create).not.toHaveBeenCalled();
  });

  // 16. Unexpected Client-Provided Slug
  it('16. Unexpected client-provided slug is forbidden by ValidationPipe (HTTP 400, repo.create not called)', async () => {
    const res = await request(app.getHttpServer())
      .post('/category')
      .send({
        name: 'Smartphones',
        slug: 'attacker-provided-slug',
      })
      .expect(400);

    expect(res.body.statusCode).toBe(400);
    expect(JSON.stringify(res.body.message)).toContain('property slug should not exist');
    expect(mockCategoryRepo.create).not.toHaveBeenCalled();
  });

  // 17. Mongoose Validation Failure
  it('17. Mongoose ValidationError is translated into safe HTTP 400 without leaking stack traces', async () => {
    mockCategoryRepo.getOne.mockResolvedValue(null);

    // Simulate Mongoose schema validation failure (e.g. internal schema violation)
    const mongooseValidationErr = new mongoose.Error.ValidationError();
    (mongooseValidationErr as any).errors = {
      name: new mongoose.Error.ValidatorError({
        message: 'Path `name` is required.',
        type: 'required',
        path: 'name',
      }),
    };

    mockCategoryRepo.create.mockRejectedValue(mongooseValidationErr);

    const res = await request(app.getHttpServer())
      .post('/category')
      .send({
        name: 'Valid Name',
      })
      .expect(400);

    expect(res.body.statusCode).toBe(400);
    expect(res.body.error).toBe('Bad Request');
    expect(res.body.stack).toBeUndefined();
  });

  // 18. Duplicate Key Error (MongoDB E11000)
  it('18. Duplicate key error (E11000) is translated into HTTP 409 without exposing collection/index names', async () => {
    mockCategoryRepo.getOne.mockResolvedValue(null);

    // Simulate concurrent race condition where DB unique index throws E11000
    const mongoDuplicateErr: any = new Error(
      'E11000 duplicate key error collection: Ecommerce.categories index: name_1 dup key: { name: "Electronics" }',
    );
    mongoDuplicateErr.code = 11000;
    mongoDuplicateErr.name = 'MongoServerError';

    mockCategoryRepo.create.mockRejectedValue(mongoDuplicateErr);

    const res = await request(app.getHttpServer())
      .post('/category')
      .send({
        name: 'Electronics',
      })
      .expect(409);

    expect(res.body.statusCode).toBe(409);
    expect(res.body.message).toBe('Category Already Exists');
    // Ensure raw MongoDB collection name and internal details are never exposed to clients
    expect(JSON.stringify(res.body)).not.toContain('Ecommerce.categories');
    expect(JSON.stringify(res.body)).not.toContain('name_1');
    expect(res.body.stack).toBeUndefined();
  });

  // 19. Simultaneous create requests with same unique value (Concurrency TOCTOU Guard)
  it('19. Simultaneous create requests with same unique name: exactly one succeeds, the other receives HTTP 409', async () => {
    let callCount = 0;
    mockCategoryRepo.getOne.mockResolvedValue(null);
    mockCategoryRepo.create.mockImplementation(async (cat) => {
      callCount++;
      if (callCount === 1) {
        return { _id: new Types.ObjectId(), ...cat };
      } else {
        // Second concurrent request hits MongoDB unique index collision (E11000)
        const err: any = new Error(
          'E11000 duplicate key error collection: Ecommerce.categories index: name_1 dup key: { name: "Smart Watch" }',
        );
        err.code = 11000;
        err.name = 'MongoServerError';
        throw err;
      }
    });

    const [req1, req2] = await Promise.all([
      request(app.getHttpServer()).post('/category').send({ name: 'Smart Watch' }),
      request(app.getHttpServer()).post('/category').send({ name: 'Smart Watch' }),
    ]);

    const statuses = [req1.status, req2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const successRes = req1.status === 201 ? req1 : req2;
    const conflictRes = req1.status === 409 ? req1 : req2;

    expect(successRes.body.success).toBe(true);
    expect(conflictRes.body.statusCode).toBe(409);
    expect(conflictRes.body.message).toBe('Category Already Exists');
    expect(conflictRes.body.stack).toBeUndefined();
  });

  describe('Category Update (PATCH) Verification Suite', () => {
    const mockCatId = new Types.ObjectId().toString();
    const existingCat = {
      _id: mockCatId,
      name: 'Laptops and Computers',
      slug: 'laptops-and-computers',
      description: 'Original description',
      image: 'https://example.com/laptop.jpg',
      folderId: 'folder_123',
    };

    // 1. Empty PATCH body
    it('Update 1: Empty PATCH body returns 200 without modifying or deleting existing fields', async () => {
      mockCategoryRepo.updateOne.mockResolvedValue(existingCat);

      const res = await request(app.getHttpServer())
        .patch(`/category/${mockCatId}`)
        .send({})
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(mockCategoryRepo.updateOne).toHaveBeenCalledWith(
        { _id: mockCatId },
        {},
      );
    });

    // 2. Missing name (valid partial description update)
    it('Update 2: Missing name allows partial description update; name and slug remain unchanged', async () => {
      mockCategoryRepo.updateOne.mockResolvedValue({
        ...existingCat,
        description: 'New updated description',
      });

      const res = await request(app.getHttpServer())
        .patch(`/category/${mockCatId}`)
        .send({
          description: 'New updated description',
        })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(mockCategoryRepo.updateOne).toHaveBeenCalledWith(
        { _id: mockCatId },
        { description: 'New updated description' },
      );
    });

    // 3. name: ""
    it('Update 3: Explicit name: "" is rejected by ValidationPipe (HTTP 400)', async () => {
      const res = await request(app.getHttpServer())
        .patch(`/category/${mockCatId}`)
        .send({ name: '' })
        .expect(400);

      expect(res.body.statusCode).toBe(400);
      expect(JSON.stringify(res.body.message)).toContain('Category name cannot be empty');
      expect(mockCategoryRepo.updateOne).not.toHaveBeenCalled();
    });

    // 4. name: "   "
    it('Update 4: Whitespace-only name is trimmed and rejected by ValidationPipe (HTTP 400)', async () => {
      const res = await request(app.getHttpServer())
        .patch(`/category/${mockCatId}`)
        .send({ name: '     ' })
        .expect(400);

      expect(res.body.statusCode).toBe(400);
      expect(mockCategoryRepo.updateOne).not.toHaveBeenCalled();
    });

    // 5. name: null
    it('Update 5: Explicit name: null is rejected by ValidationPipe (HTTP 400)', async () => {
      const res = await request(app.getHttpServer())
        .patch(`/category/${mockCatId}`)
        .send({ name: null })
        .expect(400);

      expect(res.body.statusCode).toBe(400);
      expect(JSON.stringify(res.body.message)).toContain('Category name must be a string');
      expect(mockCategoryRepo.updateOne).not.toHaveBeenCalled();
    });

    // 6. Numeric name
    it('Update 6: Numeric name is rejected by ValidationPipe (HTTP 400)', async () => {
      const res = await request(app.getHttpServer())
        .patch(`/category/${mockCatId}`)
        .send({ name: 12345 })
        .expect(400);

      expect(res.body.statusCode).toBe(400);
      expect(JSON.stringify(res.body.message)).toContain('Category name must be a string');
      expect(mockCategoryRepo.updateOne).not.toHaveBeenCalled();
    });

    // 7. Valid partial description update
    it('Update 7: Valid partial description update modifies only description', async () => {
      mockCategoryRepo.updateOne.mockResolvedValue({
        ...existingCat,
        description: 'New Description',
      });

      const res = await request(app.getHttpServer())
        .patch(`/category/${mockCatId}`)
        .send({ description: 'New Description' })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(mockCategoryRepo.updateOne).toHaveBeenCalledWith(
        { _id: mockCatId },
        { description: 'New Description' },
      );
    });

    // 8. Valid name update regenerating slug
    it('Update 8: Valid name update regenerates slug consistently', async () => {
      mockCategoryRepo.getOne.mockResolvedValue(null);
      mockCategoryRepo.updateOne.mockResolvedValue({
        ...existingCat,
        name: 'Gaming Laptops',
        slug: 'gaming-laptops',
      });

      const res = await request(app.getHttpServer())
        .patch(`/category/${mockCatId}`)
        .send({ name: 'Gaming Laptops' })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(mockCategoryRepo.updateOne).toHaveBeenCalledWith(
        { _id: mockCatId },
        expect.objectContaining({
          name: 'Gaming Laptops',
          slug: 'gaming-laptops',
        }),
      );
    });

    // 9. Duplicate name belonging to another category
    it('Update 9: Duplicate name belonging to another category throws ConflictException (HTTP 409)', async () => {
      mockCategoryRepo.getOne.mockImplementation(async (filter) => {
        if (filter.name === 'Phones') {
          return { _id: new Types.ObjectId(), name: 'Phones', slug: 'phones' };
        }
        return null;
      });

      const res = await request(app.getHttpServer())
        .patch(`/category/${mockCatId}`)
        .send({ name: 'Phones' })
        .expect(409);

      expect(res.body.statusCode).toBe(409);
      expect(res.body.message).toBe('Category Already Exists');
      expect(mockCategoryRepo.updateOne).not.toHaveBeenCalled();
    });

    // 10. Updating a category without changing its existing name
    it('Update 10: Updating a category without changing its existing name succeeds (HTTP 200)', async () => {
      mockCategoryRepo.getOne.mockResolvedValue(null);
      mockCategoryRepo.updateOne.mockResolvedValue(existingCat);

      const res = await request(app.getHttpServer())
        .patch(`/category/${mockCatId}`)
        .send({ name: 'Laptops and Computers' })
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(mockCategoryRepo.updateOne).toHaveBeenCalled();
    });

    // 11. Invalid slug generation
    it('Update 11: Name consisting purely of punctuation stripping to empty slug throws BadRequestException (HTTP 400)', async () => {
      const res = await request(app.getHttpServer())
        .patch(`/category/${mockCatId}`)
        .send({ name: '!??!?!' })
        .expect(400);

      expect(res.body.statusCode).toBe(400);
      expect(res.body.message).toContain('unable to generate a valid slug');
      expect(mockCategoryRepo.updateOne).not.toHaveBeenCalled();
    });

    // 12. Failed update does not leave name and slug inconsistent
    it('Update 12: Database failure during update throws error without corrupting state', async () => {
      mockCategoryRepo.getOne.mockResolvedValue(null);
      mockCategoryRepo.updateOne.mockRejectedValue(new Error('DB Connection Timeout'));

      const res = await request(app.getHttpServer())
        .patch(`/category/${mockCatId}`)
        .send({ name: 'Valid New Name' })
        .expect(500);

      expect(res.body.statusCode).toBe(500);
      expect(res.body.message).toBe('Internal server error');
      expect(res.body.stack).toBeUndefined();
    });
  });

  describe('Slug Generation & Normalization Suite (slugify)', () => {
    it('Slug 1: Arabic names produce deterministic transliterated slugs', async () => {
      mockCategoryRepo.getOne.mockResolvedValue(null);
      mockCategoryRepo.create.mockImplementation(async (cat) => ({ _id: new Types.ObjectId(), ...cat }));

      const res = await request(app.getHttpServer())
        .post('/category')
        .send({ name: 'ملابس رجالية' })
        .expect(201);

      expect(res.body.data.slug).toBe('mlabs-rjalyh');
    });

    it('Slug 2: English names produce lowercase kebab-case slugs', async () => {
      mockCategoryRepo.getOne.mockResolvedValue(null);
      mockCategoryRepo.create.mockImplementation(async (cat) => ({ _id: new Types.ObjectId(), ...cat }));

      const res = await request(app.getHttpServer())
        .post('/category')
        .send({ name: 'Electronics and Gadgets' })
        .expect(201);

      expect(res.body.data.slug).toBe('electronics-and-gadgets');
    });

    it('Slug 3: Mixed Arabic and English names produce deterministic slugs', async () => {
      mockCategoryRepo.getOne.mockResolvedValue(null);
      mockCategoryRepo.create.mockImplementation(async (cat) => ({ _id: new Types.ObjectId(), ...cat }));

      const res = await request(app.getHttpServer())
        .post('/category')
        .send({ name: 'ملابس Men Clothes 2026' })
        .expect(201);

      expect(res.body.data.slug).toBe('mlabs-men-clothes-2026');
    });

    it('Slug 4: Numbers are preserved in slugs', async () => {
      mockCategoryRepo.getOne.mockResolvedValue(null);
      mockCategoryRepo.create.mockImplementation(async (cat) => ({ _id: new Types.ObjectId(), ...cat }));

      const res = await request(app.getHttpServer())
        .post('/category')
        .send({ name: 'Category 12345' })
        .expect(201);

      expect(res.body.data.slug).toBe('category-12345');
    });

    it('Slug 5: Punctuation-only strings that strip to empty slug are rejected (HTTP 400)', async () => {
      const res = await request(app.getHttpServer())
        .post('/category')
        .send({ name: '---' })
        .expect(400);

      expect(res.body.statusCode).toBe(400);
      expect(mockCategoryRepo.create).not.toHaveBeenCalled();
    });

    it('Slug 6: Names that normalize into the same slug collide and are rejected (HTTP 409)', async () => {
      // First category "Electronics" is already in database with slug "electronics"
      mockCategoryRepo.getOne.mockImplementation(async (filter) => {
        if (filter.slug === 'electronics') {
          return { _id: new Types.ObjectId(), name: 'Electronics', slug: 'electronics' };
        }
        return null;
      });

      // Second category "Electronics!" normalizes to slug "electronics"
      const res = await request(app.getHttpServer())
        .post('/category')
        .send({ name: 'Electronics!' })
        .expect(409);

      expect(res.body.statusCode).toBe(409);
      expect(res.body.message).toBe('Category Already Exists');
      expect(mockCategoryRepo.create).not.toHaveBeenCalled();
    });
  });

  describe('Error Response Safety Suite', () => {
    it('Safety 1: Unknown database error caught by MongooseExceptionFilter returns safe 500 without leaking stack traces or internal DB details', async () => {
      mockCategoryRepo.getOne.mockResolvedValue(null);
      // Simulate real MongoServerError that is not E11000
      const genericDbError = new mongoose.mongo.MongoServerError({
        message: 'connection to 10.0.1.4:27017 timed out; collection Ecommerce.categories',
      });
      genericDbError.code = 89;

      mockCategoryRepo.create.mockRejectedValue(genericDbError);

      const res = await request(app.getHttpServer())
        .post('/category')
        .send({ name: 'Valid Category' })
        .expect(500);

      expect(res.body.statusCode).toBe(500);
      expect(res.body.message).toBe('An internal database error occurred');
      expect(res.body.stack).toBeUndefined();
      expect(JSON.stringify(res.body)).not.toContain('10.0.1.4');
      expect(JSON.stringify(res.body)).not.toContain('Ecommerce.categories');
    });

    it('Safety 2: Unknown non-mongoose error continues through normal NestJS pipeline without leaking stack traces', async () => {
      mockCategoryRepo.getOne.mockResolvedValue(null);
      mockCategoryRepo.create.mockRejectedValue(new Error('Unexpected disk read error'));

      const res = await request(app.getHttpServer())
        .post('/category')
        .send({ name: 'Valid Category' })
        .expect(500);

      expect(res.body.statusCode).toBe(500);
      expect(res.body.message).toBe('Internal server error');
      expect(res.body.stack).toBeUndefined();
    });
  });

  describe('ParseObjectIdPipe Integration Suite', () => {
    const validExistingId = '650000000000000000000001';
    const validNonExistentId = '650000000000000000000099';
    const invalidIdShort = '14';
    const invalidIdAlnum = 'abc123';
    const invalidIdTooLong = '6500000000000000000000012345';

    it('Pipe Integration 1: Valid existing ObjectId returns expected resource (200 OK)', async () => {
      const mockFound = {
        _id: new Types.ObjectId(validExistingId),
        name: 'Electronics',
        slug: 'electronics',
      };
      mockCategoryRepo.getOne.mockResolvedValue(mockFound);

      const res = await request(app.getHttpServer())
        .get(`/category/${validExistingId}`)
        .expect(200);

      expect(res.body._id).toBe(validExistingId);
      expect(res.body.name).toBe('Electronics');
      expect(mockCategoryRepo.getOne).toHaveBeenCalledWith({
        _id: validExistingId,
      });
    });

    it('Pipe Integration 2: Valid but nonexistent ObjectId returns 404 Not Found', async () => {
      mockCategoryRepo.getOne.mockResolvedValue(null);

      const res = await request(app.getHttpServer())
        .get(`/category/${validNonExistentId}`)
        .expect(404);

      expect(res.body.statusCode).toBe(404);
      expect(mockCategoryRepo.getOne).toHaveBeenCalledWith({
        _id: validNonExistentId,
      });
    });

    it('Pipe Integration 3: Invalid ObjectId ("14") returns 400 Bad Request with "Invalid ObjectId"', async () => {
      const res = await request(app.getHttpServer())
        .get(`/category/${invalidIdShort}`)
        .expect(400);

      expect(res.body.statusCode).toBe(400);
      expect(res.body.message).toBe('Invalid ObjectId');
    });

    it('Pipe Integration 4: Invalid ObjectId never reaches Service or Repository', async () => {
      mockCategoryRepo.getOne.mockClear();
      mockCategoryRepo.updateOne.mockClear();

      await request(app.getHttpServer())
        .get(`/category/${invalidIdAlnum}`)
        .expect(400);

      await request(app.getHttpServer())
        .patch(`/category/${invalidIdTooLong}`)
        .send({ name: 'Should Not Reach' })
        .expect(400);

      expect(mockCategoryRepo.getOne).not.toHaveBeenCalled();
      expect(mockCategoryRepo.updateOne).not.toHaveBeenCalled();
    });

    it('Pipe Integration 5: Application remains fully operational after handling invalid ObjectId requests', async () => {
      // 1. Bombard with invalid ObjectId requests
      await request(app.getHttpServer())
        .get('/category/invalid-hex-id-not-valid')
        .expect(400);

      await request(app.getHttpServer())
        .get('/category/123')
        .expect(400);

      // 2. Perform valid subsequent request
      const mockFound = {
        _id: new Types.ObjectId(validExistingId),
        name: 'Operational Category',
        slug: 'operational-category',
      };
      mockCategoryRepo.getOne.mockResolvedValue(mockFound);

      const res = await request(app.getHttpServer())
        .get(`/category/${validExistingId}`)
        .expect(200);

      expect(res.body.name).toBe('Operational Category');
    });
  });
});
