import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { MongooseExceptionFilter } from './common/filters/mongoose-exception.filter';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  logger.log('Starting NestJS application...');
  const app = await NestFactory.create(AppModule);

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
    origin: true,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Accept',
      'Idempotency-Key',
      'idempotency-key',
      'x-requested-with',
      'ngrok-skip-browser-warning',
    ],
    exposedHeaders: ['Idempotency-Key', 'idempotency-key'],
    optionsSuccessStatus: 200,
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
