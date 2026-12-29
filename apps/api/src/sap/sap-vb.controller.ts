import { Body, Controller, Get, Param, Post, Req } from '@nestjs/common';
import { sapVbRunSchema, type SapVbRunInput } from '@ares/contracts';
import type { Request } from 'express';
import { RequirePermission } from '../auth/permissions.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { outboxActorOf } from './sap.controller';
import { SapVbService } from './sap-vb.service';

@Controller('sap/vb')
export class SapVbController {
  constructor(private readonly vb: SapVbService) {}

  @Get()
  @RequirePermission('outbox.read')
  status(@Req() req: Request) {
    outboxActorOf(req);
    return this.vb.status();
  }

  @Post()
  @RequirePermission('outbox.retry')
  run(@Body(new ZodValidationPipe(sapVbRunSchema)) body: SapVbRunInput, @Req() req: Request) {
    return this.vb.enqueue(body.docs, outboxActorOf(req).userId);
  }

  @Get('jobs/:id')
  @RequirePermission('outbox.read')
  job(@Param('id') id: string, @Req() req: Request) {
    outboxActorOf(req);
    return this.vb.job(id);
  }
}
