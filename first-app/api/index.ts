import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import express, { Express, Request, Response } from 'express';
import { AppModule } from '../src/app.module';
import { MongooseExceptionFilter } from '../src/common/filters/mongoose-exception.filter';

let cachedServer: Express | null = null;

async function bootstrapServer(): Promise<Express> {
  if (cachedServer) {
    return cachedServer;
  }

  const expressApp = express();
  expressApp.get('/loaderio-6a82b9521d6ff8dbab0daf8526cab4da.txt', (_req, res) => {
    res.type('text/plain').send('loaderio-6a82b9521d6ff8dbab0daf8526cab4da');
  });
  const app = await NestFactory.create(AppModule, new ExpressAdapter(expressApp), {
    logger: ['log', 'error', 'warn'],
  });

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

      const isVercel = origin.endsWith('.vercel.app');

      if (isLocal || isNgrok || isVercel) {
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
  SwaggerModule.setup('api/docs', app, document, { customCssUrl: 'https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.17.14/swagger-ui.min.css', customJs: ['https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.17.14/swagger-ui-bundle.js', 'https://cdnjs.cloudflare.com/ajax/libs/swagger-ui/5.17.14/swagger-ui-standalone-preset.js'],
    swaggerOptions: {
      persistAuthorization: true,
      docExpansion: 'none',
      filter: true,
    },
  });

  await app.init();
  cachedServer = expressApp;
  return cachedServer;
}

export default async function handler(req: Request, res: Response) {
  const server = await bootstrapServer();
  return server(req, res);
}
