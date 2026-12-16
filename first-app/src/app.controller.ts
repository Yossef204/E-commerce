// import { Controller, Get } from '@nestjs/common';
// import { AppService } from './app.service';
// import { Public } from './common/decorators/public.decorator';

// @Controller()
// export class AppController {
//   constructor(private readonly appService: AppService) {}

//   @Public()
//   @Get()
//   getHello(): string {
//     return this.appService.getHello();
//   }
  
// }
import { Controller, Get, Header } from '@nestjs/common';

@Controller()
export class AppController {
  // ... باقي الكود بتاعك

  @Get('loaderio-6a82b9521d6ff8dbab0daf8526cab4da.txt')
  @Header('Content-Type', 'text/plain')
  verifyLoader(): string {
    return 'loaderio-6a82b9521d6ff8dbab0daf8526cab4da';
  }
}