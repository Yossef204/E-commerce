import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpStatus,
  Logger,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { Response, Request } from 'express';
import mongoose from 'mongoose';

@Catch(mongoose.Error.ValidationError, mongoose.mongo.MongoServerError)
export class MongooseExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(MongooseExceptionFilter.name);

  catch(exception: any, host: ArgumentsHost) {
    // When executing within a GraphQL context, Express response is unavailable.
    // Convert Mongoose errors into clean NestJS HTTP/GraphQL exceptions so Apollo formats them.
    if (host.getType<string>() === 'graphql') {
      if (
        exception instanceof mongoose.Error.ValidationError ||
        exception?.name === 'ValidationError'
      ) {
        const errors = exception.errors
          ? Object.values(exception.errors).map((err: any) => err.message)
          : [exception.message];
        this.logger.warn(
          `[GraphQL Mongoose Validation Error] ${errors.join(', ')}`,
        );
        throw new BadRequestException(
          errors.length === 1 ? errors[0] : errors.join(', '),
        );
      }

      if (
        exception.code === 11000 ||
        (exception?.name === 'MongoServerError' &&
          exception?.message?.includes('E11000'))
      ) {
        this.logger.warn(
          `[GraphQL Mongoose Duplicate Key Conflict] Duplicate key collision`,
        );
        throw new ConflictException('Resource Already Exists');
      }

      throw exception;
    }

    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    // 1. Mongoose Validation Error (e.g. required path missing, schema validator failed)
    if (exception instanceof mongoose.Error.ValidationError || exception?.name === 'ValidationError') {
      const errors = exception.errors
        ? Object.values(exception.errors).map((err: any) => err.message)
        : [exception.message];

      this.logger.warn(
        `[Mongoose Validation Error] ${request?.method} ${request?.url} - ${errors.join(', ')}`,
      );

      return response.status(HttpStatus.BAD_REQUEST).json({
        statusCode: HttpStatus.BAD_REQUEST,
        message: errors.length === 1 ? errors[0] : errors,
        error: 'Bad Request',
      });
    }

    // 2. Mongo Duplicate Key Error (E11000)
    if (
      exception.code === 11000 ||
      (exception?.name === 'MongoServerError' && exception?.message?.includes('E11000'))
    ) {
      this.logger.warn(
        `[Mongoose Duplicate Key Conflict] ${request?.method} ${request?.url} - Duplicate key collision`,
      );

      return response.status(HttpStatus.CONFLICT).json({
        statusCode: HttpStatus.CONFLICT,
        message: 'Resource Already Exists',
        error: 'Conflict',
      });
    }

    // Default unhandled fallback without exposing stack traces
    this.logger.error(
      `[Unhandled Mongoose Error] ${request?.method} ${request?.url}: ${exception.message}`,
      exception.stack,
    );

    return response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'An internal database error occurred',
      error: 'Internal Server Error',
    });
  }
}
