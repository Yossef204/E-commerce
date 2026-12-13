import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { MongooseExceptionFilter } from './common/filters/mongoose-exception.filter';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  logger.log('Starting NestJS application...');
  const app = await NestFactory.create(AppModule, {
    rawBody: true,
    logger: ['log', 'error', 'warn', 'debug', 'verbose'],
  });

  // Apollo Server 4 Express integration requires req.body to be defined.
  // Express body-parser skips GET requests leaving req.body undefined, causing Apollo to abort with HTTP 500.
  // Scoped exclusively to /graphql GET requests to ensure Apollo landing page and queries resolve safely.
  app.use('/graphql', (req: any, _res: any, next: any) => {
    if (req.method === 'GET' && req.body === undefined) {
      req.body = {};
    }
    next();
  });

  app.useGlobalFilters(new MongooseExceptionFilter());

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.enableCors({
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g. mobile apps, curl, server-to-server)
      if (!origin) {
        return callback(null, true);
      }

      const isLocal =
        origin === 'http://localhost:5173' ||
        origin === 'http://localhost:3000' ||
        origin.startsWith('http://localhost:') ||
        origin.startsWith('http://127.0.0.1:');

      const isNgrok =
        origin.endsWith('.ngrok-free.app') ||
        origin.endsWith('.ngrok-free.dev') ||
        origin.endsWith('.ngrok.io') ||
        /https:\/\/[a-zA-Z0-9-]+\.(ngrok-free\.(app|dev)|ngrok\.io)$/i.test(origin);

      if (isLocal || isNgrok) {
        return callback(null, true);
      }

      if (process.env.NODE_ENV !== 'production') {
        return callback(null, true);
      }

      return callback(new Error(`Origin ${origin} not allowed by CORS`));
    },
    credentials: true,
    methods: ['OPTIONS', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Accept',
      'X-Requested-With',
      'x-requested-with',
      'ngrok-skip-browser-warning',
      'Idempotency-Key',
      'idempotency-key',
    ],
    exposedHeaders: ['Idempotency-Key', 'idempotency-key'],
    preflightContinue: false,
    optionsSuccessStatus: 204,
  });

  // Swagger (OpenAPI) Documentation Setup
  const config = new DocumentBuilder()
    .setTitle('Multi-Vendor Marketplace API')
    .setDescription(
      'Enterprise E-Commerce Platform API Documentation (Ledger, Multi-Tenancy, COD Verification, Escrow, Payouts)',
    )
    .setVersion('1.0.0')
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', in: 'header' },
      'JWT-auth',
    )
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document, {
    swaggerOptions: {
      persistAuthorization: true,
      docExpansion: 'none',
      filter: true,
    },
  });

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
  logger.log(`Server listening on port ${port}`);
  logger.log(`Swagger documentation ready at: http://localhost:${port}/api/docs`);
  logger.log(`GraphQL endpoint & sandbox ready at: http://localhost:${port}/graphql`);
}
// eslint-disable-next-line @typescript-eslint/no-floating-promises
bootstrap();
