import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { AppModule } from '../src/app.module';
import { REDIS_CLIENT } from '../src/shared/cache/custom-cache.module';
import { CacheConfigService } from '../src/shared/cache/cache.config.service';
import { CACHE_SERVICE } from '../src/shared/cache/interfaces/cache-service.interface';
import * as fs from 'fs';

/**
 * Fail-closed assertion ensuring no remote, cloud, or Atlas connection string
 * can ever be selected or used by test execution.
 */
export function assertSafeTestDatabaseUri(uri: string): void {
  if (!uri || typeof uri !== 'string') {
    throw new Error(
      '[TEST_DATABASE_SAFETY_VIOLATION] Connection URI is missing or empty. Test execution aborted.',
    );
  }

  const normalized = uri.toLowerCase().trim();
  const forbiddenKeywords = [
    'mongodb+srv://',
    'cluster',
    'atlas',
    'prod',
    'production',
    'live',
    'remote',
    '.net',
    '.com',
    '.io',
  ];

  for (const keyword of forbiddenKeywords) {
    if (normalized.includes(keyword)) {
      throw new Error(
        `[TEST_DATABASE_SAFETY_VIOLATION] Refusing to connect test suite to remote/production target: "${uri}". Test execution aborted.`,
      );
    }
  }

  const isLocalLoopback =
    normalized.startsWith('mongodb://127.0.0.1') ||
    normalized.startsWith('mongodb://localhost');

  if (!isLocalLoopback) {
    throw new Error(
      `[TEST_DATABASE_SAFETY_VIOLATION] Test database target must be a local loopback in-memory instance. Received: "${uri}".`,
    );
  }
}

/**
 * Resolves local mongod binary if installed, or falls back to MongoMemoryServer default download.
 */
function resolveLocalMongodBinary(): string | undefined {
  if (process.env.MONGOMS_SYSTEM_BINARY && fs.existsSync(process.env.MONGOMS_SYSTEM_BINARY)) {
    return process.env.MONGOMS_SYSTEM_BINARY;
  }
  const defaultLocalWindowsPath = 'C:\\Program Files\\MongoDB\\Server\\9.0\\bin\\mongod.exe';
  if (fs.existsSync(defaultLocalWindowsPath)) {
    return defaultLocalWindowsPath;
  }
  return undefined;
}

/**
 * Starts an isolated in-memory MongoMemoryReplSet (WiredTiger) with loopback validation.
 */
export async function startIsolatedReplSet(): Promise<{
  replset: MongoMemoryReplSet;
  uri: string;
}> {
  // Fail-closed pre-check on current environment
  if (process.env.DB_URL) {
    try {
      assertSafeTestDatabaseUri(process.env.DB_URL);
    } catch {
      // Clear unsafe DB_URL before test harness starts
      delete process.env.DB_URL;
    }
  }

  const systemBinary = resolveLocalMongodBinary();
  const replsetOptions: any = {
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  };
  if (systemBinary) {
    replsetOptions.binary = { systemBinary };
  }

  const replset = await MongoMemoryReplSet.create(replsetOptions);
  const uri = replset.getUri();

  // Validate the generated URI immediately
  assertSafeTestDatabaseUri(uri);

  // Bind environment variables to local ephemeral instances
  process.env.DB_URL = uri;
  delete process.env.REDIS_URL;

  return { replset, uri };
}

/**
 * Stops the in-memory ReplSet safely and cleans up temporary resources.
 */
export async function stopIsolatedReplSet(replset: MongoMemoryReplSet): Promise<void> {
  if (replset) {
    try {
      await replset.stop({ doCleanup: true, force: true });
    } catch (err) {
      console.warn('[ISOLATED_HARNESS] Notice during replset teardown:', err);
    }
  }
  delete process.env.DB_URL;
  delete process.env.REDIS_URL;
}

/**
 * Factory to bootstrap an isolated NestJS application running against the safe ReplSet URI.
 */
export async function createIsolatedTestApp(
  replsetUri: string,
  options?: {
    configureApp?: (app: INestApplication) => void;
  },
): Promise<{
  app: INestApplication;
  connection: Connection;
  moduleFixture: TestingModule;
}> {
  // Enforce fail-closed guard before AppModule compiles
  assertSafeTestDatabaseUri(replsetUri);
  process.env.DB_URL = replsetUri;
  delete process.env.REDIS_URL;

  // In-memory mock stores for cache isolation without external Redis connections
  const memoryCache = new Map<string, any>();
  const mockCacheService = {
    get: async (key: string) => memoryCache.get(key) ?? null,
    set: async (key: string, value: any, _ttl?: number) => {
      memoryCache.set(key, value);
    },
    del: async (key: string) => {
      memoryCache.delete(key);
    },
    delete: async (key: string) => {
      memoryCache.delete(key);
    },
    reset: async () => {
      memoryCache.clear();
    },
  };

  const mockRedisClient = {
    get: async (key: string) => memoryCache.get(key) ?? null,
    set: async (key: string, val: any) => {
      memoryCache.set(key, val);
      return 'OK';
    },
    del: async (key: string) => {
      memoryCache.delete(key);
      return 1;
    },
    on: () => {},
    connect: async () => {},
    disconnect: async () => {},
    quit: async () => {},
    isOpen: true,
  };

  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(REDIS_CLIENT)
    .useValue(mockRedisClient)
    .overrideProvider(CacheConfigService)
    .useValue({
      createCacheOptions: () => ({ ttl: 60000 }),
    })
    .overrideProvider(CACHE_SERVICE)
    .useValue(mockCacheService)
    .compile();

  const app = moduleFixture.createNestApplication();

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  if (options?.configureApp) {
    options.configureApp(app);
  }

  await app.init();

  const connection = app.get<Connection>(getConnectionToken());

  // Secondary runtime check verifying Mongoose actually connected to loopback
  const host = connection.host || '';
  if (host && host !== '127.0.0.1' && host !== 'localhost') {
    await app.close();
    throw new Error(
      `[TEST_DATABASE_SAFETY_VIOLATION] Runtime connection host is "${host}", not local loopback! Connection terminated.`,
    );
  }

  return { app, connection, moduleFixture };
}

/**
 * Standard test fixtures for isolated multi-tenant E2E tests.
 */
export interface IE2EFixtures {
  VALID_CATEGORY_ID: string;
  SELLER_A_ENTITY_ID: string;
  SELLER_A_USER_ID: string;
  SELLER_B_ENTITY_ID: string;
  SELLER_B_USER_ID: string;
  SUPER_ADMIN_USER_ID: string;
  CUSTOMER_USER_ID: string;
}

/**
 * Seeds isolated in-memory test collections with authoritative users, selling entities,
 * and categories required by authorization guards.
 */
export async function seedDefaultE2EFixtures(
  connection: Connection,
  ids?: Partial<IE2EFixtures>,
): Promise<IE2EFixtures> {
  const fixtures: IE2EFixtures = {
    VALID_CATEGORY_ID: ids?.VALID_CATEGORY_ID || new Types.ObjectId().toHexString(),
    SELLER_A_ENTITY_ID: ids?.SELLER_A_ENTITY_ID || new Types.ObjectId().toHexString(),
    SELLER_A_USER_ID: ids?.SELLER_A_USER_ID || new Types.ObjectId().toHexString(),
    SELLER_B_ENTITY_ID: ids?.SELLER_B_ENTITY_ID || new Types.ObjectId().toHexString(),
    SELLER_B_USER_ID: ids?.SELLER_B_USER_ID || new Types.ObjectId().toHexString(),
    SUPER_ADMIN_USER_ID: ids?.SUPER_ADMIN_USER_ID || new Types.ObjectId().toHexString(),
    CUSTOMER_USER_ID: ids?.CUSTOMER_USER_ID || new Types.ObjectId().toHexString(),
  };

  const usersCol = connection.collection('users');
  const entitiesCol = connection.collection('sellingentities');
  const categoriesCol = connection.collection('categories');

  // Seed Users
  await usersCol.insertMany([
    {
      _id: new Types.ObjectId(fixtures.SELLER_A_USER_ID),
      email: `seller_a_${Date.now()}@test.com`,
      role: 'SELLER',
      status: 'ACTIVE',
      tokenVersion: 1,
      sellingEntityId: new Types.ObjectId(fixtures.SELLER_A_ENTITY_ID),
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      _id: new Types.ObjectId(fixtures.SELLER_B_USER_ID),
      email: `seller_b_${Date.now()}@test.com`,
      role: 'SELLER',
      status: 'ACTIVE',
      tokenVersion: 1,
      sellingEntityId: new Types.ObjectId(fixtures.SELLER_B_ENTITY_ID),
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      _id: new Types.ObjectId(fixtures.SUPER_ADMIN_USER_ID),
      email: `super_admin_${Date.now()}@test.com`,
      role: 'SUPER_ADMIN',
      status: 'ACTIVE',
      tokenVersion: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      _id: new Types.ObjectId(fixtures.CUSTOMER_USER_ID),
      email: `customer_${Date.now()}@test.com`,
      role: 'CUSTOMER',
      status: 'ACTIVE',
      tokenVersion: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ]);

  // Seed Selling Entities
  await entitiesCol.insertMany([
    {
      _id: new Types.ObjectId(fixtures.SELLER_A_ENTITY_ID),
      name: 'Seller A Authorized Entity',
      status: 'APPROVED',
      primaryOwnerId: new Types.ObjectId(fixtures.SELLER_A_USER_ID),
      type: 'COMPANY',
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      _id: new Types.ObjectId(fixtures.SELLER_B_ENTITY_ID),
      name: 'Seller B Authorized Entity',
      status: 'APPROVED',
      primaryOwnerId: new Types.ObjectId(fixtures.SELLER_B_USER_ID),
      type: 'COMPANY',
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ]);

  // Seed Category
  await categoriesCol.insertOne({
    _id: new Types.ObjectId(fixtures.VALID_CATEGORY_ID),
    name: 'Electronics & Gadgets',
    slug: `electronics-${Date.now()}`,
    isDeleted: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  return fixtures;
}
