import { Body, Controller, Post, Req } from '@nestjs/common';
import { resolveSystemLogSchema, webErrorSchema, type ResolveSystemLogInput, type WebErrorInput } from '@ares/contracts';
import type { Database } from '@ares/db';
import type { Request } from 'express';
import { Authenticated, RequirePermission } from '../auth/permissions.guard';
import { LimitRequests } from '../auth/rate-limit.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { InjectDb } from '../db/db.module';
import { recordSystemLog, resolveSystemLogs } from './system-log';

/** F-55: halaman Log Sistem membaca DB langsung; di sini hanya perubahan datanya. */
@Controller('system-logs')
export class SystemLogController {
  constructor(@InjectDb() private readonly db: Database) {}

  @Post('resolve')
  @RequirePermission('log.resolve')
  async resolve(@Body(new ZodValidationPipe(resolveSystemLogSchema)) body: ResolveSystemLogInput, @Req() req: Request) {
    return { resolved: await resolveSystemLogs(this.db, body.ids, req.principal!.sub) };
  }

  /** Halaman yang gagal dibuka; dikirim server web memakai sesi pengguna yang mengalaminya. */
  @Post('web')
  @Authenticated()
  @LimitRequests({ limit: 60, windowSeconds: 60 })
  async web(@Body(new ZodValidationPipe(webErrorSchema)) body: WebErrorInput, @Req() req: Request) {
    await recordSystemLog(this.db, { ...body, level: 'ERROR', source: 'web',
      userId: req.principal?.kind === 'user' ? req.principal.sub : null });
    return { recorded: true };
  }
}
