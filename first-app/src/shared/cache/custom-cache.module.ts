import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient } from 'redis';
import { CACHE_SERVICE } from './interfaces/cache-service.interface';
import { RedisCacheService } from './providers/redis-cache.service';

export const REDIS_CLIENT = 'REDIS_CLIENT';

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: async (configService: ConfigService) => {
        const redisUrl =
          configService.get<string>('REDIS_URL') ||
          configService.get<string>('cache.host');
        if (!redisUrl) {
          return null;
        }
        try {
          const client = createClient({ url: redisUrl });
          client.on('error', (err) => {
            console.warn('[REDIS_CLIENT] Redis connection notice:', err.message);
          });
          await client.connect();
          return client;
        } catch (err: any) {
          console.warn('[REDIS_CLIENT] Connection notice:', err.message);
          return null;
        }
      },
    },
    RedisCacheService,
    {
      provide: CACHE_SERVICE,
      useClass: RedisCacheService,
    },
  ],
  exports: [CACHE_SERVICE, RedisCacheService, REDIS_CLIENT],
})
export class CustomCacheModule {}


