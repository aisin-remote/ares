import { userActor } from '../auth/plant-scope';
import { Body, Controller, Get, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { runCutoffSchema, type RunCutoffInput } from '@ares/contracts';
import { RequirePermission } from '../auth/permissions.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { CutoffService } from './cutoff.service';

@Controller('cutoff')
export class CutoffController {
  constructor(private readonly cutoff: CutoffService) {}

  /** F-16: trigger manual operasional; proses berat tetap berjalan di BullMQ. */
  @Post('run')
  @RequirePermission('queue.write')
  run(
    @Body(new ZodValidationPipe(runCutoffSchema)) body: RunCutoffInput,
    @Req() req: Request,
  ) {
    return this.cutoff.enqueue(userActor(req), body);
  }

  @Get('result/:jobId')
  @RequirePermission('queue.write')
  result(@Param('jobId') jobId: string, @Req() req: Request) {
    return this.cutoff.jobStatus(jobId, userActor(req));
  }
}
