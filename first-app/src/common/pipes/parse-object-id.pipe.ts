import {
  PipeTransform,
  Injectable,
  BadRequestException,
  ArgumentMetadata,
} from '@nestjs/common';

@Injectable()
export class ParseObjectIdPipe implements PipeTransform<string, string> {
  private static readonly OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;

  transform(value: string, metadata?: ArgumentMetadata): string {
    if (
      typeof value !== 'string' ||
      !ParseObjectIdPipe.OBJECT_ID_REGEX.test(value)
    ) {
      throw new BadRequestException('Invalid ObjectId');
    }
    return value;
  }
}
